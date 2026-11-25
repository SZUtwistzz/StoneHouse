/** Stable ids of the demo scenario, shared by seed files, dev routes and tests. */
export const DEMO_IDS = {
  owner: 'own_demo',
  term: 'trm_2026_autumn',
  conn: {
    wechat: 'conn_wechat',
    qq: 'conn_qq',
    feishu: 'conn_feishu',
    gmail: 'conn_gmail',
    qqmail: 'conn_qqmail',
    netease: 'conn_163',
    changke: 'conn_changke',
    github: 'conn_github',
  },
  course: { cn: 'crs_cn', db: 'crs_db', ml: 'crs_ml' },
} as const;
