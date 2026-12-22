// The panel and bot must agree on both variant names and legacy flag fallback.
export const SKIN_VARIANTS = ['kimono', 'starry_dress', 'winter_cloak', 'vanilla'];

const outfits = new Map([
  ['冬日红斗篷', 'winter_cloak'], ['冬日雪绒红斗篷', 'winter_cloak'], ['红斗篷', 'winter_cloak'],
  ['星空裙', 'starry_dress'], ['设定星空裙', 'starry_dress'],
  ['星空和服', 'kimono'], ['和服', 'kimono'],
  ['原版', 'vanilla'], ['原版皮肤', 'vanilla'],
  ...SKIN_VARIANTS.map(v => [v, v]),
]);

export function matchSkinChange(message) {
  const match = /^(?:猫猫[，, ]*)?(?:换上|换成|换回|穿上|换装|换皮肤|换)\s*([\w\u4e00-\u9fff]+?)[吧！!。]?$/u.exec(message);
  return match ? outfits.get(match[1].toLowerCase()) : undefined;
}
