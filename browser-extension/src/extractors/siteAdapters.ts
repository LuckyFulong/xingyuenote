export interface SiteAdapter {
  id: string;
  label: string;
  match: (url: URL) => boolean;
  titleSelectors?: string[];
  authorSelectors?: string[];
  contentSelectors: string[];
  noiseSelectors?: string[];
}

export const SITE_ADAPTERS: SiteAdapter[] = [
  {
    id: 'baijiahao',
    label: '百度百家号',
    match: (url) => url.hostname === 'baijiahao.baidu.com',
    titleSelectors: ['h1._2z5dD', '[data-testid="article-title"]', '.index-module_articleTitle_28fPT', 'h1'],
    authorSelectors: ['[data-testid="author-name"]', '.index-module_authorName_7y5nA', '.author-name'],
    contentSelectors: [
      'div[data-testid="article"]',
      '[class*="article-content"]',
      '[class*="mainContent"]',
      '._18p7x',
      'article',
    ],
    noiseSelectors: [
      '#s_top_wrap',
      '.s-top-wrap',
      '[class*="topBar"]',
      '[class*="topbar"]',
      '[class*="header"]',
      '[class*="search"]',
      '[class*="login"]',
      '[class*="author"]',
      '[class*="follow"]',
      '[class*="copy"]',
      '[class*="share"]',
      '[class*="recommend"]',
      '[class*="hotList"]',
      '[class*="aside"]',
      '[class*="rightWrap"]',
    ],
  },
  {
    id: 'wechat',
    label: '微信公众号',
    match: (url) => url.hostname === 'mp.weixin.qq.com',
    titleSelectors: ['#activity-name', 'h1.rich_media_title'],
    authorSelectors: ['#js_name', '.rich_media_meta_nickname a'],
    contentSelectors: ['#js_content', '.rich_media_content'],
    noiseSelectors: [
      'mp-common-profile',
      '.rich_media_tool',
      '.reward_area',
      '#js_pc_qr_code',
      '.js_uneditable',
      '.wx_profile_card_inner',
      'svg[style*="display: none"]',
    ],
  },
  {
    id: 'zhihu',
    label: '知乎',
    match: (url) => url.hostname === 'zhuanlan.zhihu.com' || url.hostname.endsWith('.zhihu.com'),
    titleSelectors: ['h1.Post-Title', 'h1.QuestionHeader-title', 'header h1'],
    authorSelectors: ['.AuthorInfo-name .UserLink-link', '.AuthorInfo-name'],
    contentSelectors: ['.Post-RichTextContainer .RichText', '.Post-RichTextContainer', '.RichContent-inner .RichText', '.RichText'],
    noiseSelectors: [
      '.ContentItem-actions',
      '.Reward',
      '.FollowButton',
      '.RichContent-EntityWord svg',
      '.LinkCard-backdrop',
      '.Catalog',
      '.Post-SideActions',
      '.Recommendations-Main',
    ],
  },
  {
    id: 'juejin',
    label: '掘金',
    match: (url) => url.hostname === 'juejin.cn' || url.hostname.endsWith('.juejin.cn'),
    titleSelectors: ['h1.article-title', '.article-title'],
    authorSelectors: ['.author-name .name', '.username .name'],
    contentSelectors: ['#article-root .markdown-body', '#article-root', '.markdown-body'],
    noiseSelectors: [
      '.copy-code-btn',
      '.code-block-extension-header',
      '.code-block-extension-foldBtn',
      '.article-suspended-panel',
      '.recommended-area',
    ],
  },
  {
    id: 'csdn',
    label: 'CSDN',
    match: (url) => url.hostname === 'blog.csdn.net' || url.hostname.endsWith('.csdn.net'),
    titleSelectors: ['#articleContentId', 'h1.title-article'],
    authorSelectors: ['.follow-nickName', '.profile-intro-name-boxTop a'],
    contentSelectors: ['#content_views', '#article_content .markdown_views', '#article_content'],
    noiseSelectors: [
      '.hljs-button',
      '.pre-numbering',
      '.signin',
      '.hide-article-box',
      '#blogColumnPayAdvert',
      '.recommend-box',
      '.more-toolbox',
    ],
  },
  {
    id: 'jianshu',
    label: '简书',
    match: (url) => url.hostname === 'www.jianshu.com' || url.hostname === 'jianshu.com',
    titleSelectors: ['h1._1RuRku', 'article h1', 'h1'],
    authorSelectors: ['.FxYr8x a', '.author .name a'],
    contentSelectors: ['article._2rhmJa', '._2rhmJa', 'article'],
    noiseSelectors: ['.adad_container', '._13lIbp', '._19DgIp'],
  },
  {
    id: 'bilibili-read',
    label: 'B站专栏',
    match: (url) =>
      (url.hostname === 'www.bilibili.com' || url.hostname === 'm.bilibili.com')
      && (url.pathname.startsWith('/read/') || url.pathname.startsWith('/opus/')),
    titleSelectors: ['.title-container h1.title', 'h1.title', '.opus-module-title__text'],
    authorSelectors: ['.up-name', '.opus-module-author__name'],
    contentSelectors: ['#read-article-holder', '.opus-module-content', '.article-holder'],
    noiseSelectors: ['.article-action-bar', '.article-up-info', '.recommend-list'],
  },
  {
    id: 'github',
    label: 'GitHub',
    match: (url) => url.hostname === 'github.com',
    titleSelectors: ['#readme h1', '.gh-header-title .js-issue-title', 'h1'],
    authorSelectors: ['.author', '[data-testid="author-link"]'],
    contentSelectors: ['article.markdown-body', '.markdown-body', '.comment-body'],
    noiseSelectors: ['.zeroclipboard-container', 'clipboard-copy', 'a.anchor', '.markdown-heading a.anchor'],
  },
  {
    id: 'mdn',
    label: 'MDN',
    match: (url) => url.hostname === 'developer.mozilla.org',
    titleSelectors: ['article.main-page-content h1', 'main h1'],
    contentSelectors: ['article.main-page-content', 'main#content article', 'main#content'],
    noiseSelectors: ['.bc-github-link', '.section-content-note', '.page-footer'],
  },
  {
    id: 'yuque-feishu',
    label: '语雀 / 飞书文档',
    match: (url) =>
      url.hostname.endsWith('.yuque.com') ||
      url.hostname === 'www.yuque.com' ||
      url.hostname.endsWith('.feishu.cn') ||
      url.hostname.endsWith('.larkoffice.com'),
    titleSelectors: ['h1#article-title', '.ne-title', '.doc-title', 'h1'],
    contentSelectors: ['.ne-viewer-body', '.lake-content', '.yuque-doc-content', '[data-testid="doc-content"]', 'main article'],
    noiseSelectors: ['.ne-viewer-header', '.doc-comment-wrapper', '.catalog-wrapper'],
  },
];

export function matchSiteAdapter(pageUrl: string): SiteAdapter | null {
  let parsed: URL;
  try {
    parsed = new URL(pageUrl);
  } catch {
    return null;
  }
  return SITE_ADAPTERS.find((adapter) => adapter.match(parsed)) ?? null;
}
