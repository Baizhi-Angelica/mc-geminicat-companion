function extractNbtStringField(obj, keys, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 6) return null;
  if (obj.type === 'compound' && obj.value && typeof obj.value === 'object') {
    return extractNbtStringField(obj.value, keys, depth + 1);
  }
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      const value = typeof obj[key] === 'string' ? obj[key] : obj[key]?.value;
      if (typeof value === 'string' && value.trim()) return { key, id: value.trim() };
    }
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'PublicBukkitValues' || k === 'data' || k === 'value' || k === 'custom_data' || k === 'minecraft:custom_data' || k === 'tag') {
      const nested = extractNbtStringField(v, keys, depth + 1);
      if (nested) return nested;
    }
  }
  return null;
}

export function extractMillItemTag(item, keys) {
  if (!item || typeof item !== 'object') return null;
  if (item.componentMap instanceof Map) {
    const custom = item.componentMap.get('custom_data') ?? item.componentMap.get('minecraft:custom_data');
    const found = extractNbtStringField(custom, keys);
    if (found) return found;
  }
  if (Array.isArray(item.components)) {
    for (const comp of item.components) {
      if (comp?.type === 'custom_data' || comp?.type === 'minecraft:custom_data') {
        const found = extractNbtStringField(comp.data ?? comp, keys);
        if (found) return found;
      }
    }
  }
  if (item.custom_data) {
    const found = extractNbtStringField(item.custom_data, keys);
    if (found) return found;
  }
  if (item.nbt) {
    const found = extractNbtStringField(item.nbt, keys);
    if (found) return found;
  }
  return null;
}
