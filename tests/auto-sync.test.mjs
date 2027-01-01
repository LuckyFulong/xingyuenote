import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AutoSyncController,
  normalizeAutoSyncConfig,
} from '../src/autoSyncScheduler.ts';
import { isSyncChannelConfigured, loadSyncChannelConfigs } from '../src/syncChannels.ts';

function createFakeTimers() {
  let now = 1_000_000;
  let nextId = 1;
  const tasks = new Map();

  return {
    api: {
      now: () => now,
      setTimeout: (fn, ms) => {
        const id = nextId++;
        tasks.set(id, { due: now + ms, fn });
        return id;
      },
      clearTimeout: (id) => {
        tasks.delete(id);
      },
    },
    advance: async (ms) => {
      const target = now + ms;
      while (true) {
        let earliestId = null;
        let earliestDue = Infinity;
        for (const [id, task] of tasks.entries()) {
          if (task.due <= target && task.due < earliestDue) {
            earliestDue = task.due;
            earliestId = id;
          }
        }
        if (earliestId === null) break;
        const task = tasks.get(earliestId);
        tasks.delete(earliestId);
        now = earliestDue;
        task?.fn();
        await Promise.resolve();
        await Promise.resolve();
      }
      now = target;
    },
  };
}

test('AutoSyncController coalesces rapid typing into a single debounced sync', async () => {
  const clock = createFakeTimers();
  const reasons = [];
  const cfg = normalizeAutoSyncConfig({
    enabled: true,
    idleDebounceMs: 10_000,
    maxWaitMs: 60_000,
    pullIntervalMs: 300_000,
  });

  const controller = new AutoSyncController({
    getConfig: () => cfg,
    isConfigured: () => true,
    runSync: async (reason) => {
      reasons.push(reason);
      return { status: 'success' };
    },
    timers: clock.api,
  });

  // Simulate typing 25 bursts spaced 1s apart (25s total < 60s maxWait).
  for (let i = 0; i < 25; i += 1) {
    controller.markDirty(['page-1']);
    await clock.advance(1_000);
  }
  assert.equal(reasons.length, 0, 'must not sync while user is actively typing');
  assert.equal(controller.getState().phase, 'pending');
  assert.equal(controller.getState().dirtyCount, 1);

  // Stop typing for 10s -> triggers exactly 1 debounced sync.
  await clock.advance(10_000);
  assert.deepEqual(reasons, ['debounce']);
  assert.equal(controller.getState().phase, 'idle');
  assert.equal(controller.getState().dirtyCount, 0);
  controller.dispose();
});

test('AutoSyncController forces a checkpoint at maxWaitMs during uninterrupted editing', async () => {
  const clock = createFakeTimers();
  const reasons = [];
  const cfg = normalizeAutoSyncConfig({
    enabled: true,
    idleDebounceMs: 10_000,
    maxWaitMs: 30_000,
    pullIntervalMs: 300_000,
  });

  const controller = new AutoSyncController({
    getConfig: () => cfg,
    isConfigured: () => true,
    runSync: async (reason) => {
      reasons.push(reason);
      return { status: 'success' };
    },
    timers: clock.api,
  });

  for (let i = 0; i < 31; i += 1) {
    controller.markDirty(['page-1']);
    await clock.advance(1_000);
  }
  assert.deepEqual(reasons, ['max-wait']);
  controller.dispose();
});

test('AutoSyncController flushes immediately on blur/page-switch when dirty and pauses on conflict', async () => {
  const clock = createFakeTimers();
  const reasons = [];
  let nextOutcome = { status: 'success' };
  const cfg = normalizeAutoSyncConfig({
    enabled: true,
    idleDebounceMs: 12_000,
    maxWaitMs: 60_000,
    syncOnBlur: true,
  });

  const controller = new AutoSyncController({
    getConfig: () => cfg,
    isConfigured: () => true,
    runSync: async (reason) => {
      reasons.push(reason);
      return nextOutcome;
    },
    timers: clock.api,
  });

  // Clean blur does nothing.
  await controller.flushNow('blur');
  assert.equal(reasons.length, 0);

  // Dirty page switch flushes immediately.
  controller.markDirty(['page-1']);
  await controller.flushNow('page-switch');
  assert.deepEqual(reasons, ['page-switch']);

  // Conflict pauses background auto-sync until manual resolution.
  nextOutcome = { status: 'conflict', message: '检测到冲突' };
  controller.markDirty(['page-2']);
  await clock.advance(12_000);
  assert.equal(controller.getState().phase, 'conflict');

  controller.markDirty(['page-2']);
  await clock.advance(30_000);
  assert.equal(reasons.length, 2, 'must stay paused while conflict is unresolved');

  controller.notifyManualSyncSuccess();
  assert.equal(controller.getState().phase, 'idle');
  controller.dispose();
});

test('AutoSyncController backs off exponentially on transient errors and recovers on success', async () => {
  const clock = createFakeTimers();
  let calls = 0;
  const cfg = normalizeAutoSyncConfig({
    enabled: true,
    idleDebounceMs: 5_000,
    maxWaitMs: 60_000,
  });

  const controller = new AutoSyncController({
    getConfig: () => cfg,
    isConfigured: () => true,
    runSync: async () => {
      calls += 1;
      if (calls <= 2) return { status: 'error', message: 'network offline' };
      return { status: 'success' };
    },
    timers: clock.api,
  });

  controller.markDirty(['page-1']);
  await clock.advance(5_000);
  assert.equal(calls, 1);
  assert.equal(controller.getState().phase, 'backoff');
  assert.equal(controller.getState().retryCount, 1);

  await clock.advance(5_000); // First backoff step: 5s
  assert.equal(calls, 2);
  assert.equal(controller.getState().retryCount, 2);

  await clock.advance(15_000); // Second backoff step: 15s
  assert.equal(calls, 3);
  assert.equal(controller.getState().phase, 'idle');
  assert.equal(controller.getState().retryCount, 0);
  controller.dispose();
});

test('isSyncChannelConfigured validates localfolder channel cleanly', () => {
  const base = loadSyncChannelConfigs();
  assert.equal(
    isSyncChannelConfigured('localfolder', { ...base, localFolder: { rootDir: '', deviceId: 'lf-1' } }),
    false,
  );
  assert.equal(
    isSyncChannelConfigured('localfolder', { ...base, localFolder: { rootDir: 'C:\\Users\\demo\\OneDrive\\应用\\XingYueNote\\vault', deviceId: 'lf-1' } }),
    true,
  );
});

test('AutoSyncController clears pending, backoff, and periodic pull timers when unconfigured', async () => {
  const clock = createFakeTimers();
  let configured = true;
  let calls = 0;
  let shouldFail = true;
  const cfg = normalizeAutoSyncConfig({
    enabled: true,
    idleDebounceMs: 5_000,
    maxWaitMs: 60_000,
    pullIntervalMs: 30_000,
  });

  const controller = new AutoSyncController({
    getConfig: () => cfg,
    isConfigured: () => configured,
    runSync: async () => {
      calls += 1;
      if (shouldFail) return { status: 'error', message: 'transient' };
      return { status: 'success' };
    },
    timers: clock.api,
  });

  controller.refreshConfig();
  controller.markDirty(['page-1']);
  await clock.advance(5_000);
  assert.equal(calls, 1);
  assert.equal(controller.getState().phase, 'backoff');

  // Switch back to local-only -> must cancel backoff + periodic pull timers immediately.
  configured = false;
  shouldFail = false;
  controller.refreshConfig({ resetChannelState: true });
  assert.equal(controller.getState().phase, 'idle');
  assert.equal(controller.getState().retryCount, 0);
  assert.equal(controller.getState().lastError, null);
  assert.equal(controller.getState().nextSyncAt, null);

  controller.markDirty(['page-2']);
  await clock.advance(10 * 60_000);
  assert.equal(calls, 1, 'no sync must run while unconfigured / local-only');
  controller.dispose();
});

test('AutoSyncController resetChannelState clears conflict pause when switching channels', async () => {
  const clock = createFakeTimers();
  let calls = 0;
  let nextOutcome = { status: 'conflict', message: '旧通道冲突' };
  const cfg = normalizeAutoSyncConfig({
    enabled: true,
    idleDebounceMs: 5_000,
    maxWaitMs: 60_000,
    pullIntervalMs: 300_000,
  });

  const controller = new AutoSyncController({
    getConfig: () => cfg,
    isConfigured: () => true,
    runSync: async () => {
      calls += 1;
      return nextOutcome;
    },
    timers: clock.api,
  });

  controller.markDirty(['page-1']);
  await clock.advance(5_000);
  assert.equal(calls, 1);
  assert.equal(controller.getState().phase, 'conflict');

  // Switching to a new channel must clear old conflict pause, error, and resume dirty sync.
  nextOutcome = { status: 'success', syncStatus: 'pushed' };
  controller.refreshConfig({ resetChannelState: true });
  assert.equal(controller.getState().lastAutoSyncAt, null);
  assert.equal(controller.getState().lastError, null);
  assert.equal(controller.getState().phase, 'pending');

  await clock.advance(5_000);
  assert.equal(calls, 2);
  assert.equal(controller.getState().phase, 'idle');
  assert.ok(controller.getState().lastAutoSyncAt !== null);
  controller.dispose();
});
