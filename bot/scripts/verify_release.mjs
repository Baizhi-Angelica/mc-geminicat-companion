// No login, external requests, player files or actual model inference.
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { agyArgs, alternatives, modelCatalog, modelFailure, parseModels, runAgy } from '../src/agyModels.js';
import { inspectComponent } from '../../panel/maintenance.js';
import { requestSlowPlan, testProviderConnection, getPlannerTelemetry } from '../src/plannerBridge.js';

const rows = [
  'gemini-4-hydrogen-low\tGemini Hydrogen (Low)',
  'gemini-4-hydrogen-high     Gemini Hydrogen (High)',
  'gemini-helium-low   Gemini Helium (Low)',
  'gemini-4-neon-low    Gemini Neon (Low)',
  'gemini-4-carbon-high  Gemini Carbon (High)',
  'gemini-4-neon-low    Gemini Neon (Low)',
].join('\n');
const models = parseModels(rows);
assert.equal(models.length, 5);
const hydrogen = models[0].id, helium = models[2].id, neon = models[3].id;
assert.deepEqual(alternatives(hydrogen, models, 'auto'), [helium, neon]);
assert.deepEqual(alternatives(helium, models, 'auto'), [hydrogen, neon]);
assert.deepEqual(alternatives(helium, models, [helium, 'missing', neon, neon, hydrogen].join(',')), [neon, hydrogen]);
assert.deepEqual(agyArgs('gemini-helium', 'high'), ['--model', 'gemini-helium', '--effort', 'high']);
assert.deepEqual(agyArgs(helium, 'high'), ['--model', helium]);
let calls = 0;
const list = modelCatalog(async () => { calls++; return calls === 2 ? '' : rows; });
await Promise.all([list('agy'), list('agy', true)]);
assert.equal((await list('agy')).models.length, 5);
assert.equal(calls, 1);
assert.equal((await list('agy', true)).ok, false);
assert.equal((await list('agy', true)).ok, true);
for (const text of ['global quota exceeded', 'Please sign in', 'network 503', 'spawn agy ENOENT', 'account limit reached']) {
  assert.equal(modelFailure(text), '');
}
const args = { cooling: new Map(), model: hydrogen, timeoutMs: 1600, check() {}, preference: 'auto', list: async () => ({ models }) };
const trace = [];
const exec = (model, fail = '') => runAgy({ ...args, model, invoke: async id => {
  trace.push(id);
  if (fail && id === model) throw new Error(fail);
  return { parsed: true, model: id };
} });
assert.equal((await exec('normal')).model, 'normal');
assert.deepEqual(trace, ['normal']);
await assert.rejects(exec('global', 'account quota reached'), /quota/);
assert.equal(trace.length, 2);
const time = Date.now;
try {
  assert.equal((await exec('retired', 'invalid model selection')).model, helium);
  assert.equal((await exec('retired')).model, helium);
  Date.now = () => time() + 130000;
  assert.equal((await exec('retired')).model, 'retired');
} finally { Date.now = time; }
const abort = new AbortController();
await assert.rejects(runAgy({ ...args, model: 'aborted', signal: abort.signal,
  check: () => abort.signal.throwIfAborted(), invoke: async () => { throw new Error('model disabled'); },
  list: () => { abort.abort(); return new Promise(() => {}); }
}), { name: 'AbortError' });
let attempts = 0;
await assert.rejects(runAgy({ ...args, model: 'limited', invoke: async () => {
  attempts++; throw new Error('model quota exhausted');
} }));
assert.equal(attempts, 3);
console.log('catalog, selection, shared budget, quota, cooldown, cancellation ok');

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cat-test-'));
const put = async (file, text) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
};
try {
  const venv = path.join(dir, 'gatekeeper/.venv');
  const python = path.join(venv, 'Scripts/python.exe');
  const cfg = path.join(venv, 'pyvenv.cfg');
  await put(cfg, 'include-system-site-packages = false\ncommand = python -m venv ' + venv);
  await put(python, 'fixture');
  const site = path.join(venv, 'Lib/site-packages');
  for (const name of ['mediapipe','fastapi','uvicorn','huggingface_hub']) {
    const hash = createHash('sha256').update(name).digest('base64url');
    await put(path.join(site, name + '.py'), name);
    await put(path.join(site, name + '-1.dist-info/RECORD'), name + '.py,sha256=' + hash + ',' + name.length);
  }
  delete process.env.VIRTUAL_ENV;
  const inspect = (confirmation, stopped = true) => inspectComponent(dir, 'venv', confirmation, async () => stopped);
  const item = await inspect();
  assert.equal(item.safe, true);
  const yes = { ...item, exclusive: true };
  for (const changes of [{exclusive:false}, {path:dir}, {bytes:1}]) assert.equal((await inspect({...yes, ...changes})).safe, false);
  assert.equal((await inspect(yes, false)).safe, false);
  const unknown = path.join(venv, 'my-saves');
  await put(unknown, 'player');
  assert.equal((await inspect(yes)).safe, false);
  assert.equal(await fs.readFile(unknown, 'utf8'), 'player');
  await fs.unlink(unknown);
  const external = path.join(dir, 'external');
  await put(path.join(external,'world'), 'user');
  await fs.symlink(external, unknown, 'junction');
  assert.equal((await inspect(yes)).safe, false);
  assert.equal(await fs.readFile(path.join(external,'world'),'utf8'), 'user');
  await fs.unlink(unknown);
  assert.equal((await inspect(yes)).removed, true);
  assert.equal(await inspect(), null);
  const model = path.join(dir,'models/embeddinggemma-2-text-270m.litertlm');
  await put(model, 'unrecognized');
  assert.equal((await inspectComponent(dir,'model',undefined,async () => true)).safe, false);
  console.log('preview, wrong path, cancelled, busy, unknown file, link, confirmed cleanup ok');

  if (process.platform !== 'win32') {
    const cli = path.join(dir, 'fake agy');
    await put(cli, `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const id = args[args.indexOf('--model') + 1];
fs.appendFileSync(__filename+'.log', JSON.stringify(args)+'\\n');
if (args[0] === 'models') console.log(${JSON.stringify(rows)});
else if (id === 'gone' || id === 'blocked' || process.env.FIXTURE_EXHAUSTED) {
  console.log(JSON.stringify({status:'ERROR',error:'model not available'}));process.exitCode = 1;
} else if (id === 'slow') setTimeout(()=>{},10000);
else console.log(JSON.stringify({response:'{"action":"chat","say":"喵"}'}));`);
    await fs.chmod(cli, 0o755);
    Object.assign(process.env, { AGY_BIN: cli, PLANNER_BACKEND:'agy', PLANNER_MODEL:'gone',
      AGY_FALLBACK_MODELS:'auto', BACKUP_API_ORDER:'none' });
    const prompt = '完整上下文-123';
    const plan = await requestSlowPlan(prompt, 'chat');
    assert.equal(plan.model, helium);
    assert.match(getPlannerTelemetry().switchReason, /gone/);
    const log = (await fs.readFile(cli+'.log','utf8')).trim().split('\n').map(s=>JSON.parse(s));
    assert.deepEqual(log.map(a => a[0]), ['-p','models','-p']);
    assert.equal(log[0][1], log[2][1]);
    assert.match(log[0][1], /完整上下文-123/);
    assert.equal((await testProviderConnection('agy',{model:'gone'})).ok, false);
    process.env.AGY_FALLBACK_MODELS = 'off';
    process.env.PLANNER_MODEL = 'blocked';
    assert.equal((await requestSlowPlan(prompt, 'chat')).backend, 'fallback');
    process.env.PLANNER_MODEL = 'slow';
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    await assert.rejects(requestSlowPlan(prompt, 'chat', {}, {signal:controller.signal}), {name:'AbortError'});
    // No configured pi/API may receive a prompt before agy exhausts its own
    // choices. Keep the old pi selection even after the primary model changes.
    const pi = path.join(dir, 'pi');
    await put(pi, `#!/usr/bin/env node
const fs = require('fs');
fs.appendFileSync(__filename+'.log',JSON.stringify(process.argv.slice(2))+'\\n');
if(process.env.FIXTURE_PI_FAILED) process.exitCode=1;
else console.log(JSON.stringify({action:'chat',say:'收到'}));`);
    await fs.chmod(pi, 0o755);
    const requests = [];
    const server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      requests.push(JSON.parse(body));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({action:'chat',say:'ok'})}}]}));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      Object.assign(process.env, { PLANNER_BACKEND:'auto', PI_MODEL:'pi-previous', PI_BIN:pi,
        PLANNER_MODEL:hydrogen, AGY_FALLBACK_MODELS:'auto', FIXTURE_EXHAUSTED:'1',
        CUSTOM_BASE_URL:'http://127.0.0.1:' + server.address().port, CUSTOM_MODEL:'api-previous',
        CUSTOM_API_KEY:'', BACKUP_API_ORDER:'custom' });
      const before = (await fs.readFile(cli+'.log','utf8')).length;
      assert.match((await requestSlowPlan(prompt, 'chat')).model, /pi-previous$/);
      assert.equal(requests.length, 0);
      const attempts = (await fs.readFile(cli+'.log','utf8')).slice(before).trim().split('\n').map(s=>JSON.parse(s));
      assert.deepEqual(attempts.map(a=>a[a.indexOf('--model')+1]), [hydrogen,helium,neon]);
      assert.ok(attempts.every(a=>a[1]===prompt));
      process.env.FIXTURE_PI_FAILED='1';
      assert.equal((await requestSlowPlan(prompt,'chat')).model, 'api-previous');
      assert.equal(requests.length,1);
      assert.equal(requests[0].messages.at(-1).content,prompt);
      assert.equal(process.env.PLANNER_MODEL,hydrogen);
      await assert.rejects(requestSlowPlan(prompt,'chat',{}, {requestEpoch:1,getCurrentEpoch:()=>2}),{name:'AbortError'});
      assert.equal(requests.length,1);
    } finally { server.close(); }
    console.log('CLI unchanged prompt, test isolation, stop, stale request, auto → pi → API and local fallback ok');
  }
} finally {
  await fs.rm(dir, {recursive:true,force:true});
}
