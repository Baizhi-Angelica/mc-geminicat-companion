const ENTITY_FLAG_FALL_FLYING = 0x80;
const ENTITY_POSE_FALL_FLYING = 1;

/**
 * 从实体元数据（flag 0x80 / pose FALL_FLYING）与 Mineflayer elytraFlying 标志检测服务端是否已确认滑翔态
 */
export function isEntityGliding(bot) {
  const entity = bot?.entity;
  if (!entity) return false;
  if (entity.elytraFlying === true) return true;

  const meta = entity.metadata;
  if (meta && typeof meta === 'object') {
    const flags = meta[0];
    if (typeof flags === 'number' && Number.isFinite(flags) && (flags & ENTITY_FLAG_FALL_FLYING) !== 0) {
      return true;
    }
    const metaKeys = bot?.registry?.entitiesByName?.player?.metadataKeys;
    const poseIdx = Array.isArray(metaKeys) && metaKeys.indexOf('pose') >= 0 ? metaKeys.indexOf('pose') : 6;
    const rawPose = meta[poseIdx];
    if (rawPose === ENTITY_POSE_FALL_FLYING || String(rawPose ?? '').trim().toLowerCase() === 'fall_flying') {
      return true;
    }
  }

  if (entity.pose === ENTITY_POSE_FALL_FLYING || String(entity.pose ?? '').trim().toLowerCase() === 'fall_flying') {
    return true;
  }
  return false;
}
