(() => {
  const SLOGANS = [
    '以星月为墨，刻永恒之明。',
    '星有恒心，月映明辉。',
    '不落纸墨，只刻星河。',
    '把值得铭记的，交给时间与星辰。',
    '星月所至，皆为真迹。',
    '你披星戴月的每一程，星月都替你铭记。',
  ];

  // Match saved app theme or system preference
  try {
    const saved = localStorage.getItem('mynote.theme') || localStorage.getItem('theme') || 'system';
    const isDark =
      saved === 'dark' ||
      (saved !== 'light' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  } catch {
    /* ignore storage errors */
  }

  // Pick a random slogan (avoiding repeating the immediately previous one)
  let index = Math.floor(Math.random() * SLOGANS.length);
  try {
    const prev = Number(localStorage.getItem('mynote.lastSplashSlogan'));
    if (!Number.isNaN(prev) && SLOGANS.length > 1 && index === prev) {
      index = (index + 1 + Math.floor(Math.random() * (SLOGANS.length - 1))) % SLOGANS.length;
    }
    localStorage.setItem('mynote.lastSplashSlogan', String(index));
  } catch {
    /* ignore storage errors */
  }

  const el = document.getElementById('splash-slogan');
  if (el) el.textContent = SLOGANS[index];
})();
