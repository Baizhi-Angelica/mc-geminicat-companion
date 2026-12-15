import fs from 'node:fs';
import path from 'node:path';

const root = process.argv[2];
if (!root) throw new Error('Usage: node setup_voicechat.mjs <Minecraft game directory>');
const options = path.join(root, 'options.txt');
const properties = path.join(root, 'config', 'voicechat', 'voicechat-client.properties');
const read = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
const keys = read(options);

// F3+V 等调试组合键不会占用单独的 V。已有其他绑定时保留玩家的配置。
for (const line of keys.split(/\r?\n/)) {
  const [name, binding] = line.split(':');
  if (!name.startsWith('key_') || name.startsWith('key_key.debug.')) continue;
  if (['key_key.push_to_talk', 'key_key.voice_chat'].includes(name)) continue;
  if (['key.keyboard.v', 'key.keyboard.j'].includes(binding)) {
    console.warn('跳过语音配置，按键已被占用', line);
    process.exit(0);
  }
}

function update(file, content, separator, settings) {
  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  let result = content;
  for (const [key, value] of Object.entries(settings)) {
    const pattern = new RegExp('^' + key.replaceAll('.', '\\.') + separator + '[^\\r\\n]*', 'gm');
    const line = key + separator + value;
    if (pattern.test(result)) result = result.replace(pattern, line);
    else result += (result && !result.endsWith('\n') ? newline : '') + line + newline;
  }
  if (result === content) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, result);
}

update(options, keys, ':', {
  'key_key.push_to_talk': 'key.keyboard.v',
  'key_key.voice_chat': 'key.keyboard.j',
});
update(properties, read(properties), '=', { microphone_activation_type: 'PTT', denoiser: 'true' });
console.log('Simple Voice Chat 已设为按住 V 说话，J 打开语音菜单', root);
