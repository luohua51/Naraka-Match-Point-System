// 段位体系（由低到高）。图标放在 /public/ranks/<段位名>.webp
window.RANK_TIERS = [
  '凡尘武师', '绝顶高手', '云霄武圣', '星月宗师', '日曜名宿',
  '穹苍魁首', '御天尊者', '劫虚圣主', '无间泰斗',
  '无间修罗', '无双修罗', '无相龙王', '无量梵天'
];

window.rankIconUrl = function (name) {
  if (!name) return '';
  return '/ranks/' + encodeURIComponent(String(name).trim()) + '.webp';
};
