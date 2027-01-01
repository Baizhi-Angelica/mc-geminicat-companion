#!/usr/bin/env node
/**
 * 综合系统验收脚本（bot/scripts/verify_all_systems.mjs）
 * 用法：
 *   node bot/scripts/verify_all_systems.mjs [--free-play-only | --skip-live-mimo | --live-mimo] [--temp-dir DIR] [--assets-root DIR]
 */
import { matchSkinChange } from '../src/cpmSkins.js';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { renderFirstPersonPng } from '../src/visionVlm.js';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { resolvePlayerTarget, groundPlayerReply } from '../src/playerTarget.js';
import { buildWorldSnapshot } from '../src/snapshot.js';

import {
  buildTempChestCandidates,
  buildTransformedPlan,
  computeGroundYOffset,
  computeMaterialManifest,
  computeRotationSteps,
  createMillenaireBuilder,
  oppositeFacing,
  rotateBlockStateProps,
  transformLocalCoords,
} from '../src/millenaireBuilder.js';
import {
  depositMacro,
  goBackMacro,
  RATION_EXCLUSIONS,
  pickNearbySupply,
  inspectNearbySupply,
  openContainerWithTimeout,
  withdrawMacro,
  giveMacro,
  isEngageableHostile,
  isHostileThreatEntity,
  mineMacro,
  NON_ENGAGEABLE_HOSTILES,
  normalizeItemEnchants,
  patchBotDigTimeFor121,
  equipBestArmor, equipBestWeapon, scoreMeleeWeapon, selectBestBow, isEntityReachableForCombat,
  equipBestToolForBlock,
  isLikelyBuildingStructureLog,
  selectBestToolForBlock,
  sleepMacro,
} from '../src/macros.js';
import {
  BaseStateManager,
  extractChestBlockOpts, chestSyncTime,
  classifyItemCategory,
  inferChestCategory,
} from '../src/baseState.js';
import {
  getGearCatalog,
  getArmorSetsCatalog,
  equipRequestedGear,
  matchGearByQuery,
  giftMillenaireGear,
} from '../src/millenaireGear.js';
import {
  getBotDimension,
  hasGoldArmorEquipped,
  isFireResistancePotionItem,
  needsLavaEscape,
  ensureFireResistance,
  ensureNetherGoldArmor,
} from '../src/netherSurvival.js';
import {
  ELYTRA_PHASES,
  preflightElytraAudit,
  createElytraFlightController,
} from '../src/elytraFlight.js';
import {
  createRestCycleManager,
  DEFAULT_REST_REMINDER_MESSAGE,
} from '../src/restScheduler.js';
import { attachFoodGifter, giftMillenaireFood, getActiveFoodOffer, claimActiveFoodOffer } from '../src/millenaireFoods.js';
import { EMOTE_PRESETS, attachBodyLanguage } from '../src/bodyLanguage.js';
import * as choresMod from '../src/chores.js';
import {
  decideTactics, runTacticalCombat, equipNormanArmor, tacticalBlock, pillarHeight, pillarSite, endDrop, safeCombatLane, escapeLane,
  bossPhase, combatHazard, combatFood, combatConsumable, consumeCombatItem, bowAim, cageRoute, combatLanding,
} from '../src/tacticalCombat.js';
import {
  nearbyThreats, defendNearbyHostiles, guardChore, followMacro, stopFollowMacro, isFollowActive,
  shouldJumpAhead, buildSafeMovements, resolveItemName, smeltMacro,
} from '../src/macros.js';
import { attachMiningPartner, createHazardCooldown } from '../src/miningPartner.js';
import {
  normalizeEchoText,
  isNoiseTranscript,
  isLikelyEchoTranscript,
  createTranscriptDispatcher,
} from '../src/voiceChatClient.js';
import {
  ALLOWED_ACTIONS,
  fitAgyPromptForWin32,
  getPlannerTelemetry,
  parsePlannerOutput,
  requestFreePlayTurn,
  resolveFreePlayEffortAndModel,
  getConfiguredBackupProviders,
  resolveOpenAIChatEndpoint,
  testProviderConnection,
} from '../src/plannerBridge.js';
import { applyModelEffort, runAgy } from '../src/agyModels.js';
import {
  FREE_PLAY_DEFAULTS,
  FREE_PLAY_SYSTEM_PROMPT,
  getFreePlayConfig,
  computeFreePlayQuota,
  recordFreePlaySession,
  hasOverheadCover,
  renderAsciiRadar,
  renderAsciiSlice,
  buildCompassScout,
  buildFreePlayObservation,
  buildSessionPrefix,
  loadFreePlayNote,
  saveFreePlayNote,
  parseFreePlayTurnOutput,
  isPosInsideProtectedBuilding,
  isDigBlockedBlock,
  isPutBlockedItem,
  executeFreePlayOp,
  executeFreePlayCode,
  runFreePlaySession,
} from '../src/freePlay.js';
import { reviewWeight, canReplace } from '../src/planReview.js';
import {
  SandwichContextManager,
  SHARED_CHEST_DISCOVERY_FACT,
  isSharedChestDiscoveryMemory,
  compactSharedChestDiscoveryMemories,
} from '../src/contextManager.js';
import {
  isProtectedPersonalGear,
  computeWarehouseIronCount,
  combatPotion, supplyCombatItems,
} from '../src/opKitManager.js';
import { StructuredMemoryManager } from '../src/structuredMemory.js';
import {
  synthesizeMiaPcm48k,
  transcribePcm48k,
} from '../src/mimoSpeech.js';
import {
  getPublicTtsStatus,
  isTtsEnabled,
  synthesizeTtsPcm48k,
} from '../src/ttsProvider.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BOT_ROOT = path.resolve(__dirname, '..');
const PROJECT_ROOT = path.resolve(BOT_ROOT, '..');
const { values: args } = parseArgs({ options: {
  'free-play-only': { type: 'boolean' },
  'skip-live-mimo': { type: 'boolean' },
  'live-mimo': { type: 'boolean' },
  isolated: { type: 'boolean' }, // Isolation is always enabled.
  'temp-dir': { type: 'string' },
  'assets-root': { type: 'string' },
} });
const runLiveMimo = args['live-mimo'] && !args['skip-live-mimo'];
const assetsRoot = args['assets-root'] && path.resolve(args['assets-root']);

// Ignore inherited DATA_DIR. Only remove the unique child we create, never a user-supplied directory.
function checkTempParent(dir) {
  const forbidden = [path.join(PROJECT_ROOT, 'data'), ...[PROJECT_ROOT, path.dirname(PROJECT_ROOT)]
    .flatMap(root => ['paper_server_1.21.11', '开玩点这里'].map(name => path.join(root, name)))];
  for (const root of forbidden) {
    const rel = path.relative(root, dir);
    if (!rel || (!path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..')) {
      throw new Error('Refusing to use a player or installation directory for verification');
    }
  }
}

const tempParent = path.resolve(args['temp-dir'] || os.tmpdir());
checkTempParent(tempParent);
let ancestor = tempParent;
while (!fs.existsSync(ancestor)) {
  if (path.dirname(ancestor) === ancestor) throw new Error('Temporary directory root is unavailable');
  ancestor = path.dirname(ancestor);
}
checkTempParent(path.resolve(fs.realpathSync(ancestor), path.relative(ancestor, tempParent)));
fs.mkdirSync(tempParent, { recursive: true });
const tempRoot = fs.mkdtempSync(path.join(tempParent, 'geminicat-verify-'));
const dataDir = path.join(tempRoot, 'data');
process.env.DATA_DIR = dataDir;
process.env.COMPANION_ENV_FILE = path.join(tempRoot, 'test.env');
process.env.PAPER_DIR = path.join(tempRoot, 'paper');
if (!runLiveMimo) process.env.MIMO_API_KEY = 'offline-fixture';
fs.mkdirSync(dataDir);

const require = createRequire(import.meta.url);

function collectJsFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectJsFiles(full));
    } else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.mjs'))) {
      out.push(full);
    }
  }
  return out;
}

// File-backed output also works on Windows hosts that restrict child-process pipes.
function runCheck(command, argv, { stdin = 'ignore', ...options } = {}) {
  const out = path.join(tempRoot, 'child.out');
  const err = path.join(tempRoot, 'child.err');
  const stdout = fs.openSync(out, 'w');
  const stderr = fs.openSync(err, 'w');
  let result;
  try {
    result = spawnSync(command, argv, {
      windowsHide: true, timeout: 15000, ...options, stdio: [stdin, stdout, stderr],
    });
  } finally {
    fs.closeSync(stdout);
    fs.closeSync(stderr);
  }
  if (result.error) throw result.error;
  return { status: result.status, stdout: fs.readFileSync(out, 'utf8'), stderr: fs.readFileSync(err, 'utf8') };
}

function checkSyntaxAll() {
  const files = [
    ...collectJsFiles(path.join(BOT_ROOT, 'src')),
    ...collectJsFiles(path.join(PROJECT_ROOT, 'panel')),
  ];
  assert.ok(files.length >= 10, `Expected >=10 JS files, got ${files.length}`);
  const failed = [];
  for (const f of files) {
    const res = runCheck(process.execPath, ['--check', f]);
    if (res.status !== 0) {
      failed.push({ file: path.relative(PROJECT_ROOT, f), error: (res.stderr || res.stdout || '').trim() });
    }
  }
  assert.equal(failed.length, 0, `Syntax check failures: ${JSON.stringify(failed)}`);
  return { checkedFiles: files.length };
}

async function checkBlueprintsAndRotation() {
  const mcData = minecraftData('1.21.11');
  assert.ok(mcData && mcData.blocksByName, 'minecraft-data 1.21.11 blocksByName missing');

  const catalogPath = path.join(BOT_ROOT, 'blueprints', 'millenaire_catalog.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf-8'));
  assert.equal(catalog.length, 41);
  const plugin = fs.readFileSync(path.join(PROJECT_ROOT, 'paper_plugin_wand/src/main/java/com/geminicat/wand/GeminiVillageWandPlugin.java'), 'utf8');
  const profiles = new Map([...plugin.matchAll(/new ShopProfile\(\s*"([^"]+)",\s*"[^"]+",\s*"[^"]+",\s*"([^"]+)"/g)]
    .map(([, id, rate]) => [id, rate]));
  const builder = createMillenaireBuilder({ buildingsPath: path.join(dataDir, 'shop-buildings.json') });
  const shops = catalog.filter(bp => profiles.has(bp.id));
  assert.equal(shops.length, 21);
  for (const bp of catalog) {
    assert.equal(Boolean(bp.shop), profiles.has(bp.id), bp.id);
    assert.equal(builder.isShopBlueprint(bp.id), Boolean(bp.shop), bp.id);
    if (bp.shop && bp.culture !== 'norman') assert.equal(bp.shopSummary, profiles.get(bp.id), bp.id);
  }

  const blocksReg = JSON.parse(
    fs.readFileSync(path.join(BOT_ROOT, 'blueprints', 'millenaire_blocks_registry.json'), 'utf-8')
  );
  const pluginBlocksReg = JSON.parse(
    fs.readFileSync(
      path.join(PROJECT_ROOT, 'paper_plugin_wand', 'src', 'main', 'resources', 'millenaire_blocks_registry.json'),
      'utf-8'
    )
  );
  const foodsReg = JSON.parse(
    fs.readFileSync(path.join(BOT_ROOT, 'blueprints', 'millenaire_foods_registry.json'), 'utf-8')
  );
  assert.equal(blocksReg.length, 36, `Expected 36 Millenaire blocks, got ${blocksReg.length}`);
  assert.equal(pluginBlocksReg.length, 36, `Expected 36 plugin Millenaire blocks, got ${pluginBlocksReg.length}`);
  assert.equal(foodsReg.length, 20, `Expected 20 Millenaire foods, got ${foodsReg.length}`);

  const blocksById = new Map(blocksReg.map((entry) => [entry.id, entry]));
  const sodSpruceSpec = blocksById.get('sod_spruce');
  assert.ok(sodSpruceSpec, 'Missing sod_spruce in millenaire_blocks_registry.json');
  assert.equal(sodSpruceSpec.instrument, 'iron_xylophone');
  assert.equal(String(sodSpruceSpec.note), '9');
  assert.equal(String(sodSpruceSpec.powered), 'true');

  let totalBlocksChecked = 0;
  for (const bp of catalog) {
    assert.ok(bp.id && bp.name, 'Blueprint missing id/name');
    assert.ok(bp.width > 0 && bp.height > 0 && bp.depth > 0, `Invalid dimensions for ${bp.id}`);
    assert.ok(Array.isArray(bp.levels) && bp.levels.length > 0, `Blueprint ${bp.id} has no levels`);

    for (const lvl of bp.levels) {
      assert.ok(Array.isArray(lvl.blocks) && lvl.blocks.length > 0, `${bp.id} lv.${lvl.level} empty blocks`);
      for (const blk of lvl.blocks) {
        const shortName = String(blk.name || '').split('[')[0].replace(/^minecraft:/, '');
        assert.ok(
          Boolean(mcData.blocksByName[shortName]),
          `Invalid 1.21.11 block "${blk.name}" in ${bp.id} lv.${lvl.level}`
        );
        if (blk.millBlockId || shortName === 'note_block') {
          assert.ok(blk.millBlockId, `note_block missing millBlockId in ${bp.id} lv.${lvl.level}`);
          const regEntry = blocksById.get(blk.millBlockId);
          assert.ok(regEntry, `Unknown millBlockId "${blk.millBlockId}" in ${bp.id} lv.${lvl.level}`);
          assert.equal(blk.props?.instrument, regEntry.instrument);
          assert.equal(String(blk.props?.note), String(regEntry.note));
          assert.equal(String(blk.props?.powered), String(regEntry.powered || 'true'));
        }
        totalBlocksChecked += 1;
      }
    }
  }

  // Targeted Millenaire mapping & custom note_block regression assertions
  const inuitHouse = catalog.find((b) => b.id === 'inuit_large_house');
  assert.ok(inuitHouse, 'Missing blueprint inuit_large_house');
  const sodSpruceBlocks = inuitHouse.levels
    .flatMap((l) => l.blocks)
    .filter((b) => b.name === 'minecraft:note_block' && b.millBlockId === 'sod_spruce');
  assert.ok(sodSpruceBlocks.length > 0, 'inuit_large_house must use sod_spruce custom note_block');
  for (const b of sodSpruceBlocks) {
    assert.equal(b.props?.instrument, 'iron_xylophone');
    assert.equal(String(b.props?.note), '9');
    assert.equal(String(b.props?.powered), 'true');
  }

  const normanEstate = catalog.find((b) => b.id === 'norman_estate');
  assert.ok(normanEstate, 'Missing blueprint norman_estate');
  const estateBlocks = normanEstate.levels.flatMap((l) => l.blocks);
  assert.ok(
    estateBlocks.some((b) => b.name === 'minecraft:orange_stained_glass'),
    'norman_estate must map stained_glass_yellow_red to orange_stained_glass'
  );
  assert.ok(
    estateBlocks.some((b) => b.name === 'minecraft:magenta_stained_glass'),
    'norman_estate must map rosette to magenta_stained_glass'
  );

  const normanManor = catalog.find((b) => b.id === 'norman_manor');
  assert.ok(normanManor, 'Missing blueprint norman_manor');
  const manorBlocks = normanManor.levels.flatMap((l) => l.blocks);
  assert.equal(
    manorBlocks.filter((b) => b.name === 'minecraft:stripped_oak_wood').length,
    0,
    'norman_manor must map timber_frame_stairs cleanly without stripped_oak_wood regression'
  );
  assert.ok(
    manorBlocks.filter((b) => b.name === 'minecraft:oak_stairs').length >= 297,
    'norman_manor must include mapped timber_frame_stairs as oak_stairs'
  );

  const normanCattlefarm = catalog.find((b) => b.id === 'norman_cattlefarm');
  assert.ok(normanCattlefarm, 'Missing blueprint norman_cattlefarm');
  const cattleLv0 = normanCattlefarm.levels.find((l) => Number(l.level) === 0);
  assert.ok(cattleLv0, 'Missing norman_cattlefarm lv.0');
  const legacySpawnCoords = new Set(['8,1,1', '12,1,1', '8,1,8', '12,1,8']);
  assert.equal(
    cattleLv0.blocks.some((b) => legacySpawnCoords.has(`${b.x},${b.y},${b.z}`) && b.name === 'minecraft:oak_planks'),
    false,
    'norman_cattlefarm must have zero mock_animal_spawn oak_planks regressions'
  );

  // Unit assertions for rotateBlockStateProps & transformLocalCoords
  const r1 = rotateBlockStateProps(
    { facing: 'north', axis: 'x', north: 'true', south: 'false', rotation: '0', shape: 'north_south' },
    1
  );
  assert.equal(r1.facing, 'east');
  assert.equal(r1.axis, 'z');
  assert.equal(r1.east, 'true');
  assert.equal(r1.west, 'false');
  assert.equal(r1.north, undefined);
  assert.equal(r1.rotation, '4');
  assert.equal(r1.shape, 'east_west');

  const r4 = rotateBlockStateProps(rotateBlockStateProps(r1, 1), 2);
  assert.equal(r4.facing, 'north');
  assert.equal(r4.axis, 'x');
  assert.equal(r4.north, 'true');
  assert.equal(r4.rotation, '0');
  assert.equal(r4.shape, 'north_south');

  const c1 = transformLocalCoords(2, 3, 1, 10, 8, 1);
  assert.deepEqual(c1, { dx: 6, dy: 3, dz: 2, rotWidth: 8, rotDepth: 10 });
  const c2 = transformLocalCoords(c1.dx, c1.dy, c1.dz, c1.rotWidth, c1.rotDepth, 3);
  assert.equal(c2.dx, 2);
  assert.equal(c2.dy, 3);
  assert.equal(c2.dz, 1);

  // Extended BlockState rotation assertions (stairs / door / trapdoor / log / fence / slab / bed / note_block)
  const stairRot = rotateBlockStateProps({ facing: 'north', half: 'top', shape: 'inner_left' }, 1);
  assert.deepEqual(stairRot, { facing: 'east', half: 'top', shape: 'inner_left' });

  const doorLowerRot = rotateBlockStateProps({ facing: 'west', half: 'lower', hinge: 'right', open: 'false' }, 2);
  assert.deepEqual(doorLowerRot, { facing: 'east', half: 'lower', hinge: 'right', open: 'false' });

  const trapdoorRot = rotateBlockStateProps({ facing: 'south', half: 'bottom', open: 'false' }, 3);
  assert.deepEqual(trapdoorRot, { facing: 'east', half: 'bottom', open: 'false' });

  const logRot = rotateBlockStateProps({ axis: 'z' }, 1);
  assert.equal(logRot.axis, 'x');
  const logYRot = rotateBlockStateProps({ axis: 'y' }, 1);
  assert.equal(logYRot.axis, 'y');

  const slabRot = rotateBlockStateProps({ type: 'top' }, 3);
  assert.equal(slabRot.type, 'top');

  const noteBlockRot = rotateBlockStateProps({ instrument: 'banjo', note: '2', powered: 'true' }, 2);
  assert.deepEqual(noteBlockRot, { instrument: 'banjo', note: '2', powered: 'true' });

  // Norman blueprints full 4-facing buildTransformedPlan + manifest verification
  const normanBlueprints = catalog.filter((b) => b.culture === 'norman');
  assert.equal(normanBlueprints.length, 23, `Expected 23 Norman blueprints, got ${normanBlueprints.length}`);
  const facings = ['north', 'east', 'south', 'west'];
  let normanPlansVerified = 0;

  for (const bp of normanBlueprints) {
    for (const facing of facings) {
      const anchor = { x: 100, y: 64, z: -200 };
      const plan = buildTransformedPlan(bp, { anchor, facing, targetLevel: 0, isUpgrade: false });
      assert.ok(plan.total > 0, `Empty plan for ${bp.id} facing=${facing}`);
      assert.ok(plan.rotWidth > 0 && plan.rotDepth > 0);
      for (const t of [...plan.pass1, ...plan.pass2]) {
        assert.ok(t.dx >= 0 && t.dx < plan.rotWidth, `dx out of bounds in ${bp.id} ${facing}: ${t.dx}`);
        assert.ok(t.dz >= 0 && t.dz < plan.rotDepth, `dz out of bounds in ${bp.id} ${facing}: ${t.dz}`);
        assert.equal(t.wx, anchor.x + t.dx);
        assert.equal(t.wy, anchor.y + t.dy);
        assert.equal(t.wz, anchor.z + t.dz);
        if (t.props?.facing) {
          assert.ok(['north', 'east', 'south', 'west', 'up', 'down'].includes(t.props.facing));
        }
      }
      // Verify pass1 is monotonically non-decreasing in dy (layer-by-layer)
      for (let i = 1; i < plan.pass1.length; i++) {
        assert.ok(plan.pass1[i].dy >= plan.pass1[i - 1].dy, `pass1 not sorted by dy in ${bp.id}`);
      }
      const manifest = computeMaterialManifest(plan, true);
      assert.ok(manifest.total.size > 0 && manifest.byLayer.size > 0);
      normanPlansVerified += 1;
    }
    // Verify upgrade plan (lv1) preserves air carve tasks when present
    if (bp.levels.some((l) => Number(l.level) === 1)) {
      const upPlan = buildTransformedPlan(bp, {
        anchor: { x: 0, y: 64, z: 0 },
        facing: 'south',
        targetLevel: 1,
        isUpgrade: true,
      });
      assert.ok(upPlan.total > 0, `Empty upgrade lv1 plan for ${bp.id}`);
    }
  }

  // Door-facing-player orientation verification across all 4 look directions
  assert.equal(oppositeFacing('north'), 'south');
  assert.equal(oppositeFacing('south'), 'north');
  assert.equal(oppositeFacing('east'), 'west');
  assert.equal(oppositeFacing('west'), 'east');

  const doorCheckIds = [
    'geminicat_warehouse',
    'norman_guardhouse',
    'norman_forge',
    'norman_small_house',
    'norman_large_house',
    'norman_bakery',
    'norman_armoury',
  ];
  let doorOrientationsVerified = 0;
  for (const id of doorCheckIds) {
    const bp = catalog.find((b) => b.id === id);
    assert.ok(bp, `Missing blueprint ${id}`);
    for (const lookDir of facings) {
      const doorFacing = oppositeFacing(lookDir);
      const plan = buildTransformedPlan(bp, {
        anchor: { x: 0, y: 64, z: 0 },
        facing: doorFacing,
        targetLevel: 0,
        isUpgrade: false,
      });
      const lowerDoors = plan.pass2.filter(
        (t) => t.name.endsWith('_door') && t.props?.half === 'lower'
      );
      assert.ok(lowerDoors.length > 0, `No lower doors found in ${id}`);
      const hasDoorFacingPlayer = lowerDoors.some((d) => {
        if (lookDir === 'north') return d.dz >= plan.rotDepth - 3;
        if (lookDir === 'south') return d.dz <= 2;
        if (lookDir === 'east') return d.dx <= 2;
        return d.dx >= plan.rotWidth - 3; // lookDir === 'west'
      });
      assert.ok(
        hasDoorFacingPlayer,
        `${id} lookDir=${lookDir} doorFacing=${doorFacing} did not place exterior door on player-facing edge`
      );
      doorOrientationsVerified += 1;
    }
  }

  // Standard base (ground_level=-1) & basement (ground_level<-1) Y-offset & isAirCarve verification
  const surfaceY = 64;
  for (const stdId of ['norman_lumberman', 'norman_small_house', 'geminicat_warehouse']) {
    const stdBp = catalog.find((b) => b.id === stdId);
    assert.ok(stdBp, `Missing standard blueprint ${stdId}`);
    assert.equal(stdBp.ground_level, -1, `Expected ground_level=-1 for ${stdId}`);
    assert.equal(computeGroundYOffset(stdBp.ground_level), -1, `Expected yOffset=-1 for ${stdId}`);
    const stdPlan = buildTransformedPlan(stdBp, {
      anchor: { x: 0, y: surfaceY + computeGroundYOffset(stdBp.ground_level), z: 0 },
      facing: 'south',
      targetLevel: 0,
      isUpgrade: false,
    });
    assert.equal(stdPlan.groundYOffset, -1);
    const stdLowerDoors = stdPlan.pass2.filter((t) => t.name.endsWith('_door') && t.props?.half === 'lower');
    assert.ok(
      stdLowerDoors.some((d) => d.wy === surfaceY),
      `Expected ${stdId} ground-floor door to sit at surfaceY=${surfaceY}, got ${stdLowerDoors.map((d) => d.wy)}`
    );
  }

  const basementCases = [
    { id: 'byzantine_villa', expectedGroundLevel: -2, expectedOffset: -2, targetLevel: 0, expectAirCarve: false },
    { id: 'norman_large_house', expectedGroundLevel: -7, expectedOffset: -7, targetLevel: 0, expectAirCarve: true },
    { id: 'norman_estate', expectedGroundLevel: -11, expectedOffset: -11, targetLevel: 0, expectAirCarve: true },
    { id: 'norman_manor', expectedGroundLevel: -9, expectedOffset: -9, targetLevel: 1, expectAirCarve: true },
  ];
  let basementsVerified = 0;
  for (const bc of basementCases) {
    const bp = catalog.find((b) => b.id === bc.id);
    assert.ok(bp, `Missing basement blueprint ${bc.id}`);
    assert.equal(bp.ground_level, bc.expectedGroundLevel, `Unexpected ground_level for ${bc.id}`);
    assert.equal(computeGroundYOffset(bp.ground_level), bc.expectedOffset);
    const plan = buildTransformedPlan(bp, {
      anchor: { x: 0, y: surfaceY + bc.expectedOffset, z: 0 },
      facing: 'south',
      targetLevel: bc.targetLevel,
      isUpgrade: false,
    });
    assert.equal(plan.groundYOffset, bc.expectedOffset);
    const airCarves = plan.pass1.filter((t) => t.isAirCarve === true);
    if (bc.expectAirCarve) {
      assert.ok(airCarves.length > 0, `Expected basement isAirCarve tasks in pass1 for ${bc.id}`);
    }
    assert.ok(
      airCarves.every((t) => t.dy < Math.abs(bc.expectedGroundLevel)),
      `Basement isAirCarve dy exceeded |ground_level| in ${bc.id}`
    );
    const groundDoors = plan.pass2.filter((t) => t.name.endsWith('_door') && t.props?.half === 'lower');
    if (groundDoors.length > 0) {
      assert.ok(
        groundDoors.some((d) => d.wy === surfaceY),
        `Expected ${bc.id} ground-floor entrance door at surfaceY=${surfaceY}, got ${groundDoors.map((d) => d.wy)}`
      );
    }
    basementsVerified += 1;
  }

  // Standalone Notre Dame Marvel Wonder verification
  const marvelPath = path.join(BOT_ROOT, 'blueprints', 'norman_notre_dame.json');
  assert.ok(fs.existsSync(marvelPath), 'Missing bot/blueprints/norman_notre_dame.json');
  const marvelBp = JSON.parse(fs.readFileSync(marvelPath, 'utf-8'));
  assert.equal(marvelBp.id, 'norman_notre_dame');
  assert.equal(marvelBp.width, 48);
  assert.equal(marvelBp.height, 53);
  assert.equal(marvelBp.depth, 112);
  assert.equal(marvelBp.hidden, true);
  assert.equal(marvelBp.marvel, true);
  assert.equal(marvelBp.oneTimeExclusive, true);
  assert.equal(marvelBp.building_orientation, 0);
  assert.ok(Array.isArray(marvelBp.levels) && marvelBp.levels.length === 1);
  const marvelBlocks = marvelBp.levels[0].blocks;
  assert.ok(marvelBlocks.length > 25000, `Expected >25000 blocks in Notre Dame, got ${marvelBlocks.length}`);
  for (const blk of marvelBlocks) {
    const shortName = String(blk.name || '').split('[')[0].replace(/^minecraft:/, '');
    assert.ok(Boolean(mcData.blocksByName[shortName]), `Invalid 1.21.11 block "${blk.name}" in norman_notre_dame`);
  }
  let marvelOrientationsVerified = 0;
  for (const lookDir of facings) {
    const doorFacing = oppositeFacing(lookDir);
    const mPlan = buildTransformedPlan(marvelBp, {
      anchor: { x: 0, y: 64, z: 0 },
      facing: doorFacing,
      targetLevel: 0,
      isUpgrade: false,
    });
    const lowerDoors = mPlan.pass2.filter((t) => t.name.endsWith('_door') && t.props?.half === 'lower');
    assert.ok(lowerDoors.length > 0, 'No lower doors found in norman_notre_dame');
    const hasFrontPortalDoor = lowerDoors.some((d) => {
      if (lookDir === 'north') return d.dz >= mPlan.rotDepth - 5;
      if (lookDir === 'south') return d.dz <= 4;
      if (lookDir === 'east') return d.dx <= 4;
      return d.dx >= mPlan.rotWidth - 5;
    });
    assert.ok(hasFrontPortalDoor, `norman_notre_dame lookDir=${lookDir} doorFacing=${doorFacing} portal did not face player`);
    marvelOrientationsVerified += 1;
  }

  // Verify every bed in all 41 blueprints has a paired foot block at head - dir(facing)
  const BED_FOOT_OFF = { north: [0, 1], south: [0, -1], east: [-1, 0], west: [1, 0] };
  let totalBedsPaired = 0;
  for (const bp of catalog) {
    for (const lvl of bp.levels) {
      const posMap = new Map(lvl.blocks.map((b) => [`${b.x},${b.y},${b.z}`, b]));
      for (const blk of lvl.blocks) {
        if (String(blk.name).endsWith('_bed') && blk.props?.part === 'head') {
          const f = String(blk.props?.facing || 'north').toLowerCase();
          const [fdx, fdz] = BED_FOOT_OFF[f] || [0, 1];
          const foot = posMap.get(`${blk.x + fdx},${blk.y},${blk.z + fdz}`);
          assert.ok(
            foot && foot.name === blk.name && foot.props?.part === 'foot' && foot.props?.facing === f,
            `Unpaired bed head in ${bp.id} lv.${lvl.level} at (${blk.x},${blk.y},${blk.z}) facing=${f}`
          );
          totalBedsPaired += 1;
        }
      }
    }
  }
  assert.ok(totalBedsPaired >= 130, `Expected >=130 paired beds across catalog, got ${totalBedsPaired}`);

  // Also verify buildTransformedPlan auto-synthesizes missing foot half for any head-only bed blueprint
  const headOnlyBedPlan = buildTransformedPlan(
    {
      id: 'test_head_only_bed',
      width: 4,
      height: 3,
      depth: 4,
      building_orientation: 0,
      ground_level: -1,
      levels: [
        {
          level: 0,
          footprint: { width: 4, height: 3, depth: 4 },
          blocks: [{ x: 2, y: 1, z: 2, name: 'minecraft:yellow_bed', props: { facing: 'east', part: 'head' } }],
        },
      ],
    },
    { anchor: { x: 0, y: 64, z: 0 }, facing: 'north', targetLevel: 0, isUpgrade: false }
  );
  const bedFootTasks = headOnlyBedPlan.pass2.filter((t) => t.name === 'minecraft:yellow_bed' && t.props?.part === 'foot');
  const bedHeadTasks = headOnlyBedPlan.pass2.filter((t) => t.name === 'minecraft:yellow_bed' && t.props?.part === 'head');
  assert.equal(bedFootTasks.length, 1);
  assert.equal(bedHeadTasks.length, 1);
  assert.equal(bedFootTasks[0].wx, bedHeadTasks[0].wx - 1);

  return {
    blueprints: catalog.length,
    issue104: await checkUpgradePairs(catalog),
    millBlocks: blocksReg.length,
    millFoods: foodsReg.length,
    totalBlocksChecked,
    shops: shops.length,
    totalBedsPaired,
    normanBlueprints: normanBlueprints.length,
    normanPlansVerified,
    doorOrientationsVerified,
    basementsVerified,
    notreDameBlocks: marvelBlocks.length,
    marvelOrientationsVerified,
  };
}

async function checkUpgradePairs(catalog) {
  const anchor = { x: 80, y: 64, z: -110 };
  const directions = { east: [1,0], west: [-1,0], north: [0,-1], south: [0,1] };
  const partner = t => {
    const [x,z] = directions[t.props.facing] || [0,0];
    const sign = t.props.part === 'head' || t.props.half === 'upper' ? -1 : 1;
    return t.name.endsWith('_bed') ? [t.dx+x*sign,t.dy,t.dz+z*sign].join(',')
      : [t.dx,t.dy+sign,t.dz].join(',');
  };
  let plans = 0, pairs = 0;
  for (const bp of catalog) for (const facing of Object.keys(directions)) {
    const accumulated = new Map();
    for (const { level } of bp.levels) {
      const options = { anchor, facing, targetLevel: level };
      const delta = buildTransformedPlan(bp, { ...options, isUpgrade: level > 0 });
      const full = buildTransformedPlan(bp, { ...options, isUpgrade: false });
      const label = bp.id + '/' + facing + '/' + level;
      for (const [key,t] of delta.allGrid) {
        if (t.isAirCarve) accumulated.delete(key);
        else accumulated.set(key,t);
        if (!/_(bed|door)$/.test(t.name)) continue;
        const other = delta.allGrid.get(partner(t));
        assert.equal(other?.name, t.name, label + ' ' + key);
        assert.equal(other.props.facing, t.props.facing, label);
        assert.equal(partner(other), key, label);
        pairs++;
      }
      for (const [key,t] of full.allGrid) {
        if (t.isAirCarve) continue;
        assert.equal(accumulated.get(key)?.name, t.name, label + ' ' + key);
        assert.deepEqual(accumulated.get(key).props, t.props, label + ' ' + key);
      }
      assert.equal(accumulated.size, [...full.allGrid.values()].filter(t => !t.isAirCarve).length, label);
      plans++;
    }
  }

  // Real command path, including execute guards, coupled destruction, an update
  // lost after the first read, and a checkpoint trusting just one half.
  const forge = catalog.find(b => b.id === 'norman_forge');
  const facing = 'north';
  const plan = (bp, level, isUpgrade = false) =>
    buildTransformedPlan(bp, { anchor, facing, targetLevel: level, isUpgrade });
  const root = fs.mkdtempSync(path.join(tempRoot, 'upgrade-pairs-'));
  const buildingsPath = path.join(root, 'village_buildings.json');
  const catalogPath = path.join(root, 'catalog.json');
  const cells = new Map(), commands = [];
  const xyz = t => [t.wx,t.wy,t.wz].join(',');
  const put = t => cells.set(xyz(t), { name: t.name.replace('minecraft:', ''), props: t.props });
  let dropOnce = true, loseHead = false;
  const bot = {
    entity: {}, game: { dimension: 'overworld' },
    blockAt(position) {
      const c = cells.get([position.x,position.y,position.z].join(','));
      return { position, name: c?.name || 'air', getProperties: () => c?.props || {},
        boundingBox: c ? 'block' : 'empty' };
    },
    chat(cmd) {
      if (!cmd.includes('run minecraft:setblock')) return;
      const m = cmd.match(/if block ([-\d ]+) minecraft:(\w+) run minecraft:setblock \1 minecraft:(\w+)(?:\[([^\]]+)\])? (strict|replace)$/);
      assert.ok(m, cmd);
      const [,pos,old,name,state,mode] = m;
      const key = pos.replaceAll(' ', ',');
      if ((cells.get(key)?.name || 'air') !== old) return;
      const props = Object.fromEntries(state ? state.split(',').map(p => p.split('=')) : []);
      commands.push({ name, props, mode, key });
      if (loseHead && name === 'white_bed' && props.part === 'head') return;
      if (name === 'note_block' && mode !== 'strict') props.powered = 'false';
      if (mode !== 'strict' && /_(bed|door)$/.test(name)) {
        cells.delete(key);
        return;
      }
      if (name === 'air') cells.delete(key);
      else cells.set(key, { name, props });
      if (name === 'white_bed' && props.part === 'foot' && dropOnce) {
        dropOnce = false;
        setTimeout(() => cells.delete(key), 70);
      }
    },
  };
  async function upgrade(bp, level, completedKeys = []) {
    const before = plan(bp, level-1);
    const building = { id: 'existing', blueprintId: bp.id, anchor, facing, level: level-1,
      width: before.rotWidth, depth: before.rotDepth, height: before.height };
    const activeJob = { id: bp.id, buildingId: building.id, anchor, facing, world: 'world',
      level, isUpgrade: true, phase: 'pass2', completedKeys };
    fs.writeFileSync(buildingsPath, JSON.stringify({ buildings: [building], activeJob }));
    fs.writeFileSync(catalogPath, JSON.stringify([bp]));
    const builder = createMillenaireBuilder({ bot, buildingsPath, catalogPath, customBlueprintsDir: root + '/none',
      marvelBlueprintPath: root + '/none', getStepDelayMs: () => 0 });
    const result = await builder.resumeBuild();
    assert.ok(result.ok, bp.id + ' Lv.' + level + ' ' + result.message);
    assert.equal(result.placed, result.total);
    assert.equal(result.stats.placementWarnings ?? 0, loseHead ? 1 : 0);
    for (const t of plan(bp, level).pass2.filter(t => /_(bed|door)$|peony|wall_torch/.test(t.name))) {
      if (loseHead && t.props?.part === 'head') continue;
      assert.equal(cells.get(xyz(t))?.name, t.name.slice(10), xyz(t));
      assert.deepEqual(cells.get(xyz(t)).props, t.props);
    }
  }
  for (const t of plan(forge, 0).allGrid.values()) if (!t.isAirCarve) put(t);
  for (let level = 1; level <= 4; level++) {
    if (level === 4) {
      commands.length = 0;
      dropOnce = true;
      for (const t of plan(forge, 4, true).pass2.filter(t => t.name.endsWith('white_bed'))) {
        if (cells.get(xyz(t))?.name === 'white_bed') cells.delete(xyz(t));
      }
    }
    await upgrade(forge, level);
  }
  const beds = commands.filter(c => c.name === 'white_bed');
  assert.ok(beds.length >= 3 && beds.every(c => c.mode === 'strict'));
  assert.deepEqual(beds.slice(0,2).map(c => c.props.part), ['foot','head']);
  assert.ok(commands.some(c => c.name === 'note_block'));
  assert.ok(commands.every(c => c.name !== 'note_block' || c.mode === 'strict'));
  commands.length = 0;
  const fixture = { id: 'delta', width: 5, depth: 3, height: 3, levels: [
    { level: 0, blocks: [
      { x:0,y:1,z:0,name:'white_bed',props:{part:'foot',facing:'east'} },
      { x:2,y:1,z:0,name:'oak_door',props:{half:'lower',facing:'east'} },
      { x:3,y:1,z:0,name:'stone' }, { x:4,y:1,z:0,name:'wall_torch',props:{facing:'east'} },
    ] },
    { level: 1, blocks: [
      ...[1, 2].map(x => ({ x, y:1, z:2, name:'note_block',
        props:{instrument:'banjo', note:'4', powered:'true'} })),
      { x:0,y:1,z:1,name:'white_bed',props:{part:'head',facing:'south'} },
      { x:2,y:2,z:0,name:'oak_door',props:{half:'upper',facing:'south'} },
      { x:3,y:1,z:0,name:'bricks' }, { x:4,y:1,z:1,name:'peony',props:{half:'lower'} },
    ] },
  ] };
  cells.clear();
  for (const t of plan(fixture, 0).allGrid.values()) put(t);
  cells.delete('84,65,-110');
  await upgrade(fixture, 1);
  const notes = commands.filter(c => c.name === 'note_block' && c.props.instrument === 'banjo');
  assert.equal(notes.length, 2);
  assert.ok(notes.every(c => c.mode === 'strict' && c.props.powered === 'true'));
  cells.get(notes[0].key).props.powered = 'false';
  assert.ok(!cells.has('81,65,-110'));
  cells.delete('80,65,-109');
  await upgrade(fixture, 1, ['p2:0,1,0', 'p2:1,1,2', 'p2:2,1,2']);
  assert.equal(commands.filter(c => c.key === notes[0].key && c.mode === 'strict').length, 2);
  assert.equal(cells.get(notes[0].key).props.powered, 'true');
  commands.length = 0;
  loseHead = true;
  for (const t of plan(fixture, 1).pass2) {
    if (t.props?.part === 'head') cells.delete(xyz(t));
    if (t.props?.part === 'foot') cells.set(xyz(t), { name: 'red_bed', props: {} });
    if (t.props?.half === 'lower') cells.set(xyz(t), { name: 'spruce_door', props: {} });
  }
  await upgrade(fixture, 1);
  assert.equal(commands.filter(c => c.props.part === 'head').length, 3);
  assert.ok(commands.every(c => c.mode === 'strict'));

  // #111 真实升级路径：成对、屋顶、完工回补；不可达时走到 A* 的最近点继续。
  loseHead = false;
  cells.clear();
  const work = { id: 'reach', width: 25, depth: 1, height: 10, levels: [
    { level: 0, blocks: [{ x:0, y:0, z:0, name:'stone' }] },
    { level: 1, blocks: [
      { x:0, y:1, z:0, name:'oak_door', props:{half:'lower', facing:'north'} },
      { x:10, y:1, z:0, name:'white_bed', props:{part:'foot', facing:'east'} },
      { x:24, y:9, z:0, name:'note_block', props:{instrument:'banjo', note:'4', powered:'true'} },
    ] },
  ] };
  for (const t of plan(work, 0).allGrid.values()) put(t);
  const trace = [], write = bot.chat;
  let failOnce = true;
  const pathEvents = new EventEmitter();
  Object.assign(bot, {
    registry: minecraftData('1.21.11'), entity: { position: new Vec3(60,64,-108) },
    on: pathEvents.on.bind(pathEvents), removeListener: pathEvents.removeListener.bind(pathEvents),
    pathfinder: {
      setGoal() {}, setMovements() {},
      async goto(goal) {
        trace.push(['walk', goal.x, goal.z]);
        if (failOnce) {
          failOnce = false;
          pathEvents.emit('path_update', { status:'noPath', path:[new Vec3(goal.x - 6,64,goal.z)] });
          throw new Error('no path');
        }
        bot.entity.position = new Vec3(goal.x + 0.5, 64, goal.z + 2.5);
      },
    },
    async lookAt(pos) { trace.push(['look', pos.floored().toArray().join(',')]); },
    swingArm() { trace.push(['swing']); },
    chat(cmd) {
      write(cmd);
      if (!cmd.includes('run minecraft:setblock')) return;
      const c = commands.at(-1);
      trace.push(['write', c.key, bot.entity.position.x]);
      if (c.name === 'note_block') cells.delete('80,65,-110');
    },
  });
  await upgrade(work, 1);
  assert.deepEqual(trace.slice(0,2), [['walk',90,-110],['walk',84,-110]]);
  const writes = trace.filter(t => t[0] === 'write');
  for (const key of ['80,65,-110','90,65,-110','104,73,-110']) {
    const i = trace.findIndex(t => t[0] === 'write' && t[1] === key);
    assert.deepEqual(trace.slice(i-2,i), [['look',key],['swing']], JSON.stringify(trace));
  }
  assert.ok(writes.slice(2).every(([,key,x]) => Math.abs(Number(key.split(',')[0]) + 0.5 - x) <= 4.5));
  assert.deepEqual(trace.slice(-3,-1), [['look','80,65,-110'],['swing']]);
  assert.equal(writes.filter(t => t[1] === '80,65,-110').length, 2);
  assert.equal(pathEvents.listenerCount('path_update'), 0);

  // #111 实机单格坑。复用升级流程，检查实际落块时的位置，以及埋块后的下一次走近。
  Object.assign(anchor, { x:207, y:63, z:207 });
  const pit = { id:'pit', width:10, depth:1, height:1, levels:[
    { level:0, blocks:[{x:0,y:0,z:0,name:'dirt'}] },
    { level:1, blocks:[{x:0,y:0,z:0,name:'spruce_planks'}, {x:9,y:0,z:0,name:'bricks'}] },
  ] };
  bot.username = 'GeminiCat';
  bot.inventory = {items:()=>[], emptySlotCount:()=>0};
  for (const mode of ['jump','stuck','buried','head','vertical']) {
    cells.clear();
    bot.entity.position = new Vec3(207.38,63,207.3);
    for (let x=205; x<=217; x++) for (let z=205; z<=209; z++) {
      if (x === 207 && z === 207) continue;
      if (mode !== 'vertical') cells.set([x,63,z].join(','),{name:'stone'});
    }
    cells.set('207,62,207',{name:'stone'});
    if (mode === 'buried' || mode === 'head') cells.set('207,63,207',{name:'spruce_planks'});
    if (mode === 'head') cells.set('207,64,207',{name:'stone'});
    const moves = [];
    bot.pathfinder.goto = async goal => {
      moves.push(['walk', goal.x, goal.y]);
      if (mode === 'stuck' && goal.y != null) return;
      bot.entity.position = new Vec3(goal.x + 0.5, goal.y ?? 64, goal.z + 0.5);
    };
    bot.chat = cmd => {
      if (cmd.startsWith('/minecraft:tp GeminiCat ')) {
        const [x,y,z] = cmd.split(' ').slice(2).map(Number);
        moves.push(['tp',x,y]);
        bot.entity.position = new Vec3(x,y,z);
      }
      if (cmd.includes('run minecraft:setblock 207 63 207')) {
        moves.push(['floor',bot.entity.position.y]);
      }
      write(cmd);
    };
    await upgrade(pit, 1);
    assert.equal(cells.get('207,63,207')?.name,'spruce_planks',mode);
    assert.equal(cells.get('216,63,207')?.name,'bricks',mode);
    if (mode === 'jump') assert.deepEqual(moves[0],['walk',208,64]);
    if (mode === 'stuck') assert.ok(moves.some(m => m[0] === 'tp' && m[2] === 64));
    if (mode === 'buried' || mode === 'vertical') assert.deepEqual(moves[0],['tp',207.5,64]);
    if (mode === 'head') assert.deepEqual(moves[0],['tp',207.5,65]);
    if (mode !== 'buried' && mode !== 'head') assert.deepEqual(moves.find(m => m[0] === 'floor'),['floor',64]);
    assert.ok(moves.some(m => m[0] === 'walk' && m[1] === 216), JSON.stringify(moves));
  }
  return { plans, pairs: pairs / 2, forgeLevels: 5, whiteBedWrites: beds.length, halfResume: true, approach: true, pitEscape:true };
}

async function checkBuilderAuthorityAndPersistence() {
  const tmpDir = fs.mkdtempSync(path.join(tempRoot, 'geminicat-builder-verify-'));
  try {
    const buildingsPath = path.join(tmpDir, 'village_buildings.json');
    const builder = createMillenaireBuilder({ buildingsPath });

    // 1) Authority gate: startBuild without wandAuthorized must be rejected
    const blocked = await builder.startBuild({
      blueprintId: 'norman_lumberman',
      anchor: { x: 10, y: 64, z: 10 },
      facing: 'north',
      wandAuthorized: false,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'wand_authorization_required');

    // 1b) Hidden catalog & Marvel Wonder authority gate
    const publicCatalog = builder.getCatalogSummaries();
    assert.equal(publicCatalog.length, 41, `Public catalog must stay 41, got ${publicCatalog.length}`);
    assert.equal(publicCatalog.some((b) => b.id === 'norman_notre_dame'), false);
    const fullCatalog = builder.getCatalogSummaries({ includeHidden: true });
    assert.ok(fullCatalog.some((b) => b.id === 'norman_notre_dame' && b.hidden === true && b.marvel === true));

    const marvelBlocked = await builder.startBuild({
      blueprintId: 'norman_notre_dame',
      anchor: { x: 10, y: 64, z: 10 },
      facing: 'north',
      wandAuthorized: true,
      marvelWandAuthorized: false,
    });
    assert.equal(marvelBlocked.ok, false);
    assert.equal(marvelBlocked.reason, 'marvel_wand_required');

    // 2) Persistence & breakpoint recovery across reload
    const persistedSample = {
      buildings: [
        {
          id: 'norman_lumberman@50,64,50',
          blueprintId: 'norman_lumberman',
          name: '诺曼樵夫小屋',
          culture: 'norman',
          anchor: { x: 50, y: 64, z: 50 },
          facing: 'east',
          level: 0,
          maxLevel: 4,
          width: 8,
          height: 8,
          depth: 10,
        },
      ],
      activeJob: {
        id: 'norman_forge',
        name: '诺曼铁匠工坊',
        level: 0,
        isUpgrade: false,
        placed: 42,
        total: 295,
        phase: 'pass1',
        currentLayer: 2,
        blockIndex: 42,
        anchor: { x: 120, y: 64, z: -80 },
        facing: 'south',
        tempChest: { primary: { x: 118, y: 64, z: -80 }, secondary: { x: 118, y: 64, z: -79 }, facing: 'west' },
        scaffolds: [{ x: 119, y: 64, z: -80, kind: 'plank' }],
        paused: true,
        pausedReason: 'night',
        completedKeys: ['p1:0,0,0'],
      },
    };
    fs.writeFileSync(buildingsPath, JSON.stringify(persistedSample, null, 2), 'utf-8');

    const reloaded = createMillenaireBuilder({ buildingsPath });
    const status = reloaded.getStatus();
    assert.equal(status.buildings.length, 1);
    assert.equal(status.activeJob.id, 'norman_forge');
    assert.equal(status.activeJob.currentLayer, 2);
    assert.equal(status.activeJob.blockIndex, 42);
    assert.equal(status.activeJob.pausedReason, 'night');
    assert.equal(status.activeJob.scaffoldCount, 1);
    assert.equal(reloaded.isTempChestPos({ x: 118, y: 64, z: -80 }), true);
    assert.equal(reloaded.isTempChestPos({ x: 118, y: 64, z: -79 }), true);
    assert.equal(reloaded.isTempChestPos({ x: 120, y: 64, z: -80 }), false);
    assert.ok(reloaded.getResumableJob() !== null);

    const regions = reloaded.getProtectedRegionSpecs();
    assert.equal(regions.length, 2);
    assert.equal(computeRotationSteps(3, 'south'), 3);

    // 2b) Marvel +12 explosion protection buffer check
    const marvelBuilder = createMillenaireBuilder({
      buildingsPath: path.join(tmpDir, 'marvel_buildings.json'),
    });
    fs.writeFileSync(
      path.join(tmpDir, 'marvel_buildings.json'),
      JSON.stringify({
        buildings: [
          {
            id: 'norman_notre_dame@0,64,0',
            blueprintId: 'norman_notre_dame',
            name: '诺曼奇观·巴黎圣母院',
            marvel: true,
            anchor: { x: 0, y: 64, z: 0 },
            width: 48,
            height: 53,
            depth: 112,
          },
        ],
        activeJob: null,
      }),
      'utf-8'
    );
    const marvelRegions = createMillenaireBuilder({
      buildingsPath: path.join(tmpDir, 'marvel_buildings.json'),
    }).getProtectedRegionSpecs();
    assert.equal(marvelRegions.length, 1);
    assert.equal(marvelRegions[0].buffer, 12);
    assert.ok(marvelBuilder);

    // 3) Double-chest placement slot parity (primary=right -> 0..26, secondary=left -> 27..53)
    const chestSpots = buildTempChestCandidates(10, 8, { x: 100, y: 64, z: 200 });
    assert.equal(chestSpots.length, 4);
    for (const spot of chestSpots) {
      assert.equal(spot.type1, 'right', `Expected primary chest type=right for ${spot.facing}`);
      assert.equal(spot.type2, 'left', `Expected secondary chest type=left for ${spot.facing}`);
    }

    // 4) Combat hostile parity & chores export check
    assert.equal(typeof choresMod.runFlattenChore, 'function');
    assert.equal(isHostileThreatEntity({ name: 'evoker', position: { x: 0, y: 0, z: 0 } }), true);
    assert.equal(isEngageableHostile({ name: 'evoker', position: { x: 0, y: 0, z: 0 } }), true);
    assert.equal(isEngageableHostile({ name: 'creaking', position: { x: 0, y: 0, z: 0 } }), true);
    assert.equal(isEngageableHostile({ name: 'creeper', position: { x: 0, y: 0, z: 0 } }), false);
    assert.equal(NON_ENGAGEABLE_HOSTILES.has('creeper'), true);

    return {
      authorityGateEnforced: true,
      marvelGateEnforced: true,
      reloadedBuildings: status.buildings.length,
      protectedRegionsSynced: regions.length,
      marvelBuffer: marvelRegions[0].buffer,
      resumableLayer: status.activeJob.currentLayer,
      chestParityVerified: chestSpots.length,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function checkClientAssetsAndShaders() {
  const clientRoot = path.join(
    assetsRoot,
    '开玩点这里',
    '.minecraft',
    'versions',
    '1.21.11-Fabric'
  );
  const irisJar = path.join(clientRoot, 'mods', 'iris-fabric-1.10.8+mc1.21.11.jar');
  const rpZip = path.join(clientRoot, 'resourcepacks', 'Millenaire_Heritage_1.21.11.zip');
  const shader1 = path.join(clientRoot, 'shaderpacks', 'ComplementaryUnbound_r5.9.3.zip');
  const shader2 = path.join(clientRoot, 'shaderpacks', 'BSL_v10.1.8.zip');
  const irisProps = path.join(clientRoot, 'config', 'iris.properties');
  const optionsTxt = path.join(clientRoot, 'options.txt');

  for (const [label, file, minBytes] of [
    ['iris', irisJar, 500 * 1024],
    ['resourcepack', rpZip, 100 * 1024],
    ['shader1', shader1, 500 * 1024],
    ['shader2', shader2, 500 * 1024],
  ]) {
    assert.ok(fs.existsSync(file), `Missing ${label}: ${file}`);
    assert.ok(fs.statSync(file).size > minBytes, `${label} too small: ${file}`);
  }
  assert.ok(fs.existsSync(irisProps), 'Missing iris.properties');
  assert.ok(
    fs.readFileSync(irisProps, 'utf-8').includes('ComplementaryUnbound_r5.9.3.zip'),
    'iris.properties missing ComplementaryUnbound shaderPack'
  );
  assert.ok(
    fs.readFileSync(optionsTxt, 'utf-8').includes('file/Millenaire_Heritage_1.21.11.zip'),
    'options.txt missing auto-enabled Millenaire_Heritage_1.21.11.zip'
  );
  const paperGlobalCandidates = [
    path.join(assetsRoot, 'paper_server_1.21.11', 'config', 'paper-global.yml'),
  ];
  const paperGlobalYml = paperGlobalCandidates.find((p) => fs.existsSync(p));
  assert.ok(paperGlobalYml, 'Missing paper_server_1.21.11/config/paper-global.yml');
  assert.match(
    fs.readFileSync(paperGlobalYml, 'utf-8'),
    /^\s*disable-noteblock-updates:\s*true\b/m,
    'paper-global.yml must keep disable-noteblock-updates: true'
  );
  return {
    irisBytes: fs.statSync(irisJar).size,
    resourcePackBytes: fs.statSync(rpZip).size,
    shader1Bytes: fs.statSync(shader1).size,
    shader2Bytes: fs.statSync(shader2).size,
    disableNoteblockUpdates: true,
  };
}

function checkRequiredJars() {
  const targets = [
    {
      name: 'GeminiVillageWand.jar',
      file: path.join(assetsRoot, 'paper_server_1.21.11', 'plugins', 'GeminiVillageWand.jar'),
      minBytes: 10 * 1024,
    },
    {
      name: 'voicechat-bukkit-2.6.27.jar',
      file: path.join(assetsRoot, 'paper_server_1.21.11', 'plugins', 'voicechat-bukkit-2.6.27.jar'),
      minBytes: 500 * 1024,
    },
    {
      name: 'voicechat-fabric-1.21.11-2.6.27.jar',
      file: path.join(
        assetsRoot,
        '开玩点这里',
        '.minecraft',
        'versions',
        '1.21.11-Fabric',
        'mods',
        'voicechat-fabric-1.21.11-2.6.27.jar'
      ),
      minBytes: 500 * 1024,
    },
  ];

  const sizes = {};
  for (const t of targets) {
    assert.ok(fs.existsSync(t.file), `Missing required JAR: ${t.file}`);
    const st = fs.statSync(t.file);
    assert.ok(st.size > t.minBytes, `JAR too small (${st.size} <= ${t.minBytes}): ${t.name}`);
    sizes[t.name] = st.size;
  }
  return sizes;
}

async function checkOpKitManager() {
  // 真实插件通过 PublicBukkitValues 标记权杖。快捷栏满时也不能用 unequip 丢弃手中物品。
  const wand = { name: 'breeze_rod', components: [
    { type: 'custom_data', data: { PublicBukkitValues: { 'geminicat:village_wand': 1 } } },
  ] };
  const material = { name: 'breeze_rod' };
  assert.equal(isProtectedPersonalGear(wand), true);
  assert.equal(isProtectedPersonalGear(material), false);
  const slots = Array(45).fill(wand);
  const actor = {
    heldItem: wand, inventory: { slots }, setQuickBarSlot(i) { this.heldItem = slots[36 + i]; },
    async openContainer() { assert.notEqual(this.heldItem, wand); return { ok: true }; },
  };
  assert.equal((await openContainerWithTimeout(actor, {})).container, null);
  slots[41] = material;
  assert.ok((await openContainerWithTimeout(actor, {})).container.ok);
  assert.equal(actor.heldItem, material);
  slots[42] = null;
  actor.heldItem = wand;
  await openContainerWithTimeout(actor, {});
  assert.equal(actor.heldItem, null);
  assert.equal(slots[36], wand);
  assert.equal(
    isProtectedPersonalGear({ name: 'stone_pickaxe' }, { ironKitUnlocked: false }),
    true
  );
  assert.equal(
    isProtectedPersonalGear({ name: 'stone_shovel' }, { ironKitUnlocked: false }),
    true
  );
  assert.equal(
    isProtectedPersonalGear({ name: 'stone_pickaxe' }, { ironKitUnlocked: true }),
    false
  );
  assert.equal(
    isProtectedPersonalGear({ name: 'stone_shovel' }, { ironKitUnlocked: true }),
    false
  );
  assert.equal(
    isProtectedPersonalGear(
      { name: 'stone_pickaxe', enchants: [{ name: 'vanishing_curse', lvl: 1 }] },
      { ironKitUnlocked: true }
    ),
    true
  );
  assert.equal(
    isProtectedPersonalGear(
      { name: 'oak_log', custom_data: { geminicat_personal: 1 } },
      { ironKitUnlocked: false }
    ),
    true
  );
  assert.equal(
    isProtectedPersonalGear({ name: 'iron_chestplate' }, { ironKitUnlocked: true }),
    true
  );
  assert.equal(
    isProtectedPersonalGear({ name: 'cobblestone' }, { ironKitUnlocked: true }),
    false
  );

  const mockBase = {
    getAggregatedChestItems: () => ({
      iron_ingot: 38,
      iron_block: 2, // 18
      raw_iron: 8,   // 38 + 18 + 8 = 64
    }),
  };
  const mockBot = {
    inventory: {
      items: () => [{ name: 'iron_ingot', count: 5 }],
      slots: [],
    },
  };
  const baseIron = computeWarehouseIronCount(mockBase, null);
  assert.equal(baseIron, 64);
  assert.ok(baseIron >= 64, '64 iron should trigger unlock');

  const withBotIron = computeWarehouseIronCount(mockBase, mockBot);
  assert.equal(withBotIron, 69);

  // On-demand tool auto-refill & mismatched-tool unequip verification
  const mc121 = minecraftData('1.21.11');
  const invItems = [];
  const chats = [];
  const equipped = [];
  let unequippedHand = 0;
  const fakeBot = {
    username: 'GeminiCat',
    registry: mc121,
    heldItem: null,
    _opKitContext: {
      baseState: { isIronKitUnlocked: () => false },
      isEnabled: () => true,
    },
    inventory: {
      items: () => invItems,
      slots: [],
    },
    chat(msg) {
      chats.push(msg);
      const m = msg.match(/\/minecraft:give\s+\S+\s+minecraft:([a-z_]+)/);
      if (m) {
        const grantedName = m[1];
        const def = mc121.itemsByName[grantedName];
        invItems.push({ name: grantedName, type: def?.id ?? 1, slot: 36 + invItems.length, count: 1 });
      }
    },
    async equip(item) {
      this.heldItem = item;
      equipped.push(item.name);
    },
    async unequip(dest) {
      if (dest === 'hand') {
        this.heldItem = null;
        unequippedHand += 1;
      }
    },
  };

  // 1) Broken stone_pickaxe on stone -> auto-refills & equips stone_pickaxe immediately
  const gotPick = await equipBestToolForBlock(fakeBot, { name: 'stone' });
  assert.equal(gotPick?.name, 'stone_pickaxe');
  assert.equal(fakeBot.heldItem?.name, 'stone_pickaxe');

  // 2) Digging dirt while holding stone_pickaxe & missing shovel -> auto-refills & switches to stone_shovel
  const gotShovel = await equipBestToolForBlock(fakeBot, { name: 'dirt' });
  assert.equal(gotShovel?.name, 'stone_shovel');
  assert.equal(fakeBot.heldItem?.name, 'stone_shovel');

  // 3) If auto-refill is disabled and no shovel exists, holding stone_pickaxe on dirt must unequip hand
  const pickOnly = invItems.find((i) => i.name === 'stone_pickaxe');
  invItems.splice(0, invItems.length, pickOnly);
  fakeBot.heldItem = pickOnly;
  fakeBot._opKitContext.isEnabled = () => false;
  const dirtNoRefill = await equipBestToolForBlock(fakeBot, { name: 'dirt' });
  assert.equal(dirtNoRefill, null);
  assert.equal(fakeBot.heldItem, null);
  assert.equal(unequippedHand, 1);

  // 4) When iron kit unlocked, missing pickaxe auto-refills iron_pickaxe
  invItems.length = 0;
  fakeBot.heldItem = null;
  const fakeIronBot = {
    ...fakeBot,
    _opKitContext: {
      baseState: { isIronKitUnlocked: () => true },
      isEnabled: () => true,
    },
  };
  const gotIronPick = await equipBestToolForBlock(fakeIronBot, { name: 'stone' });
  assert.equal(gotIronPick?.name, 'iron_pickaxe');

  // Verify building structure logs are NEVER mistaken for wild trees
  const houseBlocks = new Map([
    ['10,64,10', { name: 'dark_oak_log', getProperties: () => ({ axis: 'y' }) }],
    ['11,64,10', { name: 'oak_planks', getProperties: () => ({}) }],
    ['20,64,20', { name: 'oak_log', getProperties: () => ({ axis: 'x' }) }],
    ['30,64,30', { name: 'oak_log', getProperties: () => ({ axis: 'y' }) }],
    ['30,65,30', { name: 'oak_log', getProperties: () => ({ axis: 'y' }) }],
    ['30,66,30', { name: 'oak_leaves', getProperties: () => ({}) }],
  ]);
  const structBot = {
    _isProtectedBuildingBlock: (x, y, z) => x === 50 && z === 50,
    blockAt: (p) => houseBlocks.get(`${p.x},${p.y},${p.z}`) || { name: 'air', getProperties: () => ({}) },
  };
  assert.equal(isLikelyBuildingStructureLog(structBot, new Vec3(10, 64, 10)), true, 'Log next to oak_planks must be rejected');
  assert.equal(isLikelyBuildingStructureLog(structBot, new Vec3(20, 64, 20)), true, 'Horizontal log beam must be rejected');
  assert.equal(isLikelyBuildingStructureLog(structBot, new Vec3(50, 64, 50)), true, 'Log inside protected building region must be rejected');
  assert.equal(isLikelyBuildingStructureLog(structBot, new Vec3(30, 64, 30)), false, 'Wild standing tree log must be allowed');

  return { baseIron, withBotIron, autoRefillVerified: true, wrongToolUnequipVerified: true, buildingLogGuardVerified: true };
}

function checkStructuredMemory() {
  const tmpDir = fs.mkdtempSync(path.join(tempRoot, 'geminicat-mem-verify-'));
  try {
    const smPath = path.join(tmpDir, 'structured_memory.json');
    const legacyPath = path.join(tmpDir, 'memory.json');
    const sm = new StructuredMemoryManager(smPath, legacyPath);

    const lm = sm.addLandmark('樱花温泉', { x: 120, y: 65, z: -40 }, 'landmark');
    assert.ok(lm && lm.name === '樱花温泉');

    // 显式写入一条长期记忆，再写入 45 条短期经历（含美食投喂）：长期 memory.json 绝不被短期经历污染或覆盖
    sm.addMemory('主人喜欢诺曼风格村庄');
    sm.addEpisode('亲手向 Owner 投喂了「诺曼慢炖牛肚」×2', { title: '美食投喂', mood: 'happy' });
    for (let i = 1; i <= 45; i++) {
      sm.addEpisode(`共同冒险事件 #${i}`, { title: `事件${i}`, mood: 'happy' });
    }
    const eps = sm.getEpisodes(100);
    assert.equal(eps.length, 40, `Episode cap should be 40, got ${eps.length}`);

    const legacyAfter = JSON.parse(fs.readFileSync(legacyPath, 'utf-8'));
    assert.equal(legacyAfter.length, 1, `Long-term memory.json must not be polluted by short-term episodes (got ${legacyAfter.length})`);
    assert.equal(legacyAfter[0].fact, '主人喜欢诺曼风格村庄');

    // Reload from disk to verify persistence and landmark permanence
    const smReloaded = new StructuredMemoryManager(smPath, legacyPath);
    assert.equal(smReloaded.getLandmarks().length, 1);
    assert.equal(smReloaded.getLandmarks()[0].name, '樱花温泉');
    assert.equal(smReloaded.getEpisodes(100).length, 40);

    const happyMood = smReloaded.setMood('happy', '找到钻石啦');
    assert.ok(happyMood.ttsStyle.includes('开心雀跃'));
    assert.ok(happyMood.valence > 0.8);

    const shakenMood = smReloaded.setMood('shaken', '遇到苦力怕');
    assert.ok(shakenMood.ttsStyle.includes('紧张'));
    assert.ok(shakenMood.valence < 0);

    return { landmarks: smReloaded.getLandmarks().length, episodesCap: eps.length };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function checkVoiceDefaults() {
  const root = path.join(tempRoot, 'client');
  const options = path.join(root, 'options.txt');
  const properties = path.join(root, 'config', 'voicechat', 'voicechat-client.properties');
  const setup = () => {
    const res = runCheck(process.execPath, [path.join(__dirname, 'setup_voicechat.mjs'), root]);
    assert.equal(res.status, 0, res.stderr);
  };
  setup();
  assert.match(fs.readFileSync(properties, 'utf8'), /^microphone_activation_type=PTT$/m);
  assert.match(fs.readFileSync(properties, 'utf8'), /^denoiser=true$/m);
  const defaults = fs.readFileSync(options, 'utf8');
  assert.match(defaults, /^key_key.push_to_talk:key.keyboard.v$/m);
  assert.match(defaults, /^key_key.voice_chat:key.keyboard.j$/m);
  const legacy = 'key_key.debug.dumpVersion:key.keyboard.v\r\nkey_key.voice_chat:key.keyboard.v\r\n';
  fs.writeFileSync(options, legacy + 'key_other:key.keyboard.j\r\n');
  fs.writeFileSync(properties, 'microphone_activation_type=VOICE\r\n');
  setup();
  assert.equal(fs.readFileSync(options, 'utf8'), legacy + 'key_other:key.keyboard.j\r\n');
  assert.equal(fs.readFileSync(properties, 'utf8'), 'microphone_activation_type=VOICE\r\n');
  fs.writeFileSync(options, legacy);
  setup();
  setup();
  assert.equal(fs.readFileSync(options, 'utf8'), legacy.replace('voice_chat:key.keyboard.v', 'voice_chat:key.keyboard.j') +
    'key_key.push_to_talk:key.keyboard.v\r\n');
  assert.equal(fs.readFileSync(properties, 'utf8'), 'microphone_activation_type=PTT\r\ndenoiser=true\r\n');
  return { ptt: 'V', menu: 'J', conflictSkipped: true };
}

async function checkCavePartnerAndTactics() {
  const registry = minecraftData('1.21.11');
  const map = new Map(), commands = [], messages = [], placements = [], attacks = [], equipped = [];
  const origin = new Vec3(0.5, 24, 0.5);
  const owner = { position: origin.offset(-3, 0, 0) };
  const work = { mode: 'follow', actor: 'Alice' };
  const sword = { name: 'iron_sword', custom_data: { 'geminicat:mill_gear': 'norman_sword' } };
  const items = [{ name: 'netherite_sword' }, { name: 'enchanted_golden_apple' }, { name: 'totem_of_undying' },
    { name: 'potion' }, { name: 'bow', enchants: [{ name: 'power', lvl: 5 }] }, { name: 'arrow' },
    { name: 'iron_pickaxe', type: registry.itemsByName.iron_pickaxe.id }, { name: 'torch' },
    { name: 'cobblestone' }, sword, { name: 'bread' }];
  items.forEach((it, slot) => { it.slot = 9 + slot; });
  const make = (position, name) => ({
    position, name, type: registry.blocksByName[name].id, light: 10, skyLight: 0,
    boundingBox: ['torch', 'wall_torch', 'air'].includes(name) ? 'empty' : 'block',
    canHarvest: id => id === registry.itemsByName.iron_pickaxe.id,
  });
  const put = (p, name) => map.set(p.toString(), make(p, name));
  let dug, stoppedDig = 0, resume = 0, task, label, visible = true;
  const controls = new Set(), uses = [];
  const bot = Object.assign(new EventEmitter(), {
    version: '1.21.11', registry, game: { dimension: 'overworld' },
    entity: { position: origin, onGround: true }, players: { Alice: { entity: owner } },
    entities: {}, world: { raycast: () => null }, health: 20, food: 19,
    inventory: { items: () => items, slots: [], emptySlotCount: () => 5 },
    blockAt: p => map.get(p.toString()) ?? make(p, p.y < 24 ? 'stone' : 'air'),
    canSeeBlock: () => visible, canDigBlock: () => true,
    findBlocks: ({ matching }) => [...map.values()].filter(b => matching.includes(b.type)).map(b => b.position),
    async equip(item, dest) {
      equipped.push(item);
      if (dest === 'off-hand') this.inventory.slots[45] = item;
      else bot.heldItem = item;
    },
    chat: msg => commands.push(msg),
    async placeBlock(support, face) {
      const p = support.position.plus(face);
      placements.push(p);
      put(p, bot.heldItem.name === 'torch' && !face.y ? 'wall_torch' : bot.heldItem.name);
    },
    dig(block) {
      dug = block;
      bot.targetDigBlock = block;
      return new Promise(resolve => {
        bot.stopDigging = () => { stoppedDig++; bot.targetDigBlock = null; resolve(); };
      });
    },
    async lookAt() {}, pathfinder: { setGoal() {}, setMovements() {} },
    setControlState: (k, val) => val ? controls.add(k) : controls.delete(k),
    clearControlStates: () => controls.clear(),
    activateItem: () => uses.push(bot.heldItem),
    deactivateItem: () => uses.push('release'),
    attack: e => attacks.push({ time: Date.now(), e, held: bot.heldItem, sprint: controls.has('sprint') }),
  });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const mob = (name, d, id) => ({ name, id, position: origin.offset(d, 0, 0), metadata: {} });
  const partner = attachMiningPartner(bot, {
    getWork: () => work, isAvailable: () => true,
    resumeFollow: () => resume++,
    runTask(kind, fn) {
      label = kind;
      task = fn(new AbortController().signal);
      return task;
    },
    say: msg => messages.push(msg),
  });
  const p = new Vec3(2, 24, 0);
  const now = Date.now();
  try {
    owner.position = origin.offset(128, 0, 0);
    partner.tick();
    assert.deepEqual(commands, []);
    owner.position = origin.offset(128.01, 0, 0);
    partner.tick();
    bot.players.Alice.entity = null;
    partner.tick();
    assert.deepEqual(commands, ['/tpa Alice']);
    bot.players.Alice.entity = owner;
    owner.position = origin.offset(-3, 0, 0);
    put(p, 'spawner');
    for (const target of ['spawner', 'minecraft:spawner']) {
      assert.equal((await mineMacro(bot, { target })).reason, 'protected_spawner');
    }
    await assert.rejects(bot.dig(make(p, 'iron_ore')), /protected_spawner/);
    assert.equal(dug, undefined);
    partner.tick(now);
    await task;
    assert.deepEqual(placements, [p.offset(0, 1, 0)]);
    assert.match(messages[0], /Alice.*刷怪笼.*\(2, 24, 0\)/);
    partner.tick(now + 12000);
    assert.equal(messages.length, 1);
    put(p.offset(0, 1, 0), 'stone');
    partner.tick(now + 15000);
    await task;
    assert.equal(placements[1].y, p.y);
    assert.equal(placements[1].distanceTo(p), 1);
    assert.equal(messages.length, 1);
    bot.game.dimension = 'the_nether';
    partner.tick(now + 18000);
    await task;
    assert.equal(messages.length, 2);
    assert.equal(placements.length, 2);
    map.clear();
    put(p.plus(new Vec3(0, 0, 1)), 'deepslate_diamond_ore');
    visible = false;
    partner.tick(now + 21000);
    assert.equal(dug, undefined);
    visible = true;
    partner.tick(now + 24000);
    await tick();
    assert.equal(dug.name, 'deepslate_diamond_ore');
    bot.entities[1] = mob('zombie', 2, 1);
    partner.tick();
    await task;
    assert.equal(stoppedDig, 1);
    partner.tick();
    await tick();
    assert.equal(label, 'guard');
    bot.players.Alice.entity = null;
    partner.tick();
    await task;
    assert.equal(controls.size, 0);
    assert.deepEqual(commands, ['/tpa Alice']);
    bot.players.Alice.entity = owner;
    bot.entities = {};
    const before = resume;
    partner.tick();
    assert.ok(resume > before);
    // Repeat the mine with the owner crossing the fence mid-dig, without combat.
    dug = null;
    partner.tick(now + 34000);
    await tick();
    assert.equal(dug?.name, 'deepslate_diamond_ore');
    owner.position = origin.offset(147, 0, 0);
    partner.tick();
    await task;
    assert.equal(stoppedDig, 2);
    assert.equal(bot.targetDigBlock, null);
    assert.deepEqual(commands, ['/tpa Alice']); // same session, still on cooldown
    owner.position = origin.offset(-3, 0, 0);
  } finally { partner.stop(); }

  const wave = [...Array(10).fill('zombie'), ...Array(3).fill('skeleton'), 'creeper', 'creeper', 'spider', 'spider']
    .map((name, i) => mob(name, i < 10 ? 2.3 : i < 13 ? 12 : i < 15 ? 3 : 2, i));
  wave[14].metadata[16] = 1;
  const scan = list => {
    bot.entities = Object.fromEntries(list.map(e => [e.id, e]));
    return nearbyThreats(bot, 20);
  };
  const plan = (list, health = 20) => decideTactics(scan(list), { canBuild: true, health, canShoot: true });
  for (const name of ['cobblestone', 'cobbled_deepslate', 'deepslate', 'stone', 'netherrack',
    'blackstone', 'basalt', 'polished_basalt', 'dirt', 'coarse_dirt', 'andesite', 'diorite',
    'granite', 'tuff', 'oak_planks', 'warped_planks', 'stone_bricks', 'polished_blackstone_bricks']) {
    assert.equal(tacticalBlock([{ name }])?.name, name);
  }
  assert.equal(tacticalBlock(['sand', 'gravel', 'white_concrete_powder', 'tnt', 'chest', 'red_bed',
    'spawner', 'diamond_ore', 'crafting_table', 'infested_stone_bricks'].map(name => ({ name }))), undefined);
  assert.equal(tacticalBlock([{ name: 'stone_bricks' }, { name: 'dirt' }, { name: 'netherrack' },
    { name: 'cobblestone' }]).name, 'netherrack');
  assert.equal(tacticalBlock([{ name: 'dirt', custom_data: { geminicat_personal: 1 } }]), undefined);

  const brute = mob('piglin_brute', 2, 50);
  assert.equal(plan([wave[0], wave[15], brute]).target.entity, brute);
  assert.equal(plan([brute]).action, 'sprint');
  assert.equal(plan([mob('piglin_brute', 5, 51)]).action, 'pillar');
  assert.equal(plan([mob('piglin_brute', 10, 51), wave[10]]).action, 'bow');
  assert.equal(plan([brute, wave[14]]).target.entity, wave[14]);
  const pig = mob('piglin', 8, 52);
  pig.equipment = [{ name: 'crossbow' }];
  const undead = mob('zombified_piglin', 3, 53);
  assert.equal(scan([pig, undead]).length, 0);
  pig.metadata[15] = undead.metadata[15] = 4;
  assert.equal(scan([pig])[0].ranged, true);
  assert.equal(scan([undead]).length, 1);
  for (const name of ['hoglin', 'magma_cube', 'blaze', 'wither_skeleton', 'ghast']) {
    assert.equal(scan([mob(name, 8, 54)])[0].ranged, ['ghast', 'blaze'].includes(name));
  }
  const slots = [];
  slots[8] = { name: 'golden_boots' };
  slots[5] = { name: 'golden_helmet' };
  await equipNormanArmor({
    game: { dimension: 'minecraft:the_nether' },
    inventory: { slots, items: () => [{ name: 'norman_boots' }], emptySlotCount: () => 5 },
    equip: () => assert.fail('replaced gold'), unequip: () => assert.fail('removed gold'),
  }, undefined, true);

  map.clear();
  const back = new Vec3(-1, 0, 0);
  for (const [name, step] of [['lava', 1], ['fire', 2], ['magma_block', 3], ['air', 3]]) {
    for (let depth = 1; depth <= 4; depth++) put(new Vec3(-step, 24 - depth, 0), name);
    assert.equal(safeCombatLane(bot, back), false, name);
    const side = escapeLane(bot, scan([brute]));
    assert.ok(side && Math.abs(side.z - origin.z) > 1 && safeCombatLane(bot, side.minus(origin)));
    map.clear();
  }
  for (const [ceiling, expected] of [[3, 0], [4, 0], [5, 3], [6, 4], [7, 5]]) {
    put(new Vec3(0, 24 + ceiling, 0), 'stone');
    assert.equal(pillarHeight(bot, 5), expected);
    map.clear();
  }

  // Bastion regression: a brute closes while we are on the first block.
  const closeBrute = mob('piglin_brute', 1.3, 55);
  {
    const shield = { name: 'shield' }, slots = [];
    slots[9] = shield;
    const swaps = [];
    const fighter = Object.assign(new EventEmitter(), bot, {
      entities: { 55: closeBrute }, heldItem: items[0],
      inventory: { slots, items: () => [items[0], ...slots.slice(9,45).filter(Boolean)] },
      async equip(item, dest) {
        if (dest === 'off-hand') {
          swaps.push(item.name);
          const from = slots.indexOf(item);
          [slots[from], slots[45]] = [slots[45], item];
        } else this.heldItem = item;
      },
      async moveSlotItem(src,dst) {
        assert.equal(src,45);
        assert.ok(dst >= 9 && dst <= 44 && !slots[dst]);
        slots[dst] = slots[src];
        slots[src] = null;
      },
      attack() {},
    });
    await equipBestArmor(fighter);
    assert.equal(slots[45], undefined);
    const combat = new AbortController();
    const fighting = defendNearbyHostiles(fighter, { signal: combat.signal, autoCombatSupplies: false });
    await tick();
    const during = slots[45];
    combat.abort();
    await assert.rejects(fighting, { name: 'AbortError' });
    assert.equal(during, shield);
    assert.equal(slots[9], shield);
    assert.equal(slots[45], null);
    fighter.entities = {};
    await defendNearbyHostiles(fighter, { timeoutMs: 50 });
    assert.deepEqual(swaps, ['shield']);
    slots[45] = shield;
    slots.fill({ name: 'stone' }, 9, 45);
    await equipBestArmor(fighter);
    assert.equal(slots[45], shield);
    slots[11] = null;
    await equipBestArmor(fighter);
    assert.equal(slots[11], shield);
    for (const name of ['totem_of_undying','bread']) {
      slots[45] = { name };
      await equipBestArmor(fighter);
      await equipNormanArmor(fighter, undefined, true);
      assert.equal(slots[45].name, name);
    }
  }
  let counterHit;
  const stranded = Object.assign(new EventEmitter(), bot, {
    entity: { position: origin.offset(0, 1, 0), onGround: true },
    entities: { 55: closeBrute }, heldItem: { name: 'netherrack' },
    async equip(item) { this.heldItem = item; },
    attack(enemy) { counterHit = [enemy, this.heldItem]; },
  });
  put(origin.floored(), 'netherrack');
  assert.ok(escapeLane(stranded, nearbyThreats(stranded, 20)));
  for (const drop of [2, 3, 4]) {
    stranded.entity.position = origin.offset(0, drop, 0);
    assert.equal(safeCombatLane(stranded, back), drop < 4);
  }
  stranded.entity.position = origin.offset(0, 1, 0);
  for (let x = -1; x <= 1; x++) {
    for (let z = -1; z <= 1; z++) {
      if (x || z) put(new Vec3(x, 24, z), 'lava');
    }
  }
  assert.equal(escapeLane(stranded, nearbyThreats(stranded, 20)), null);
  const trapped = new AbortController();
  const counter = defendNearbyHostiles(stranded, { signal: trapped.signal });
  await tick();
  trapped.abort();
  await assert.rejects(counter, { name: 'AbortError' });
  assert.deepEqual(counterHit, [closeBrute, items[0]]);
  map.clear();

  const swimmer = Object.assign(new EventEmitter(), bot, {
    entity: { position: origin, effects: {} },
    attack: () => assert.fail('attacked while swimming'),
    async lookAt(point) { this.destination = point; },
  });
  put(new Vec3(0, 23, 0), 'lava');
  assert.ok(needsLavaEscape(swimmer));
  swimmer.entity.effects[11] = { id: 11, duration: 40 };
  assert.equal(needsLavaEscape(swimmer), false);
  swimmer.entity.effects = {};
  put(origin.floored(), 'lava');
  const swimming = new AbortController();
  const rescue = runTacticalCombat(swimmer, {
    signal: swimming.signal, scan: () => assert.fail('scanned before lava escape'),
  });
  await tick();
  const escaping = controls.has('jump') && controls.has('forward');
  swimming.abort();
  await assert.rejects(rescue, { name: 'AbortError' });
  assert.ok(escaping);
  assert.equal(Math.hypot(swimmer.destination.x - origin.x, swimmer.destination.z - origin.z), 1);
  assert.equal(controls.size, 0);
  map.clear();
  assert.equal(scan(wave).length, 17);
  assert.equal(plan(wave).target.entity, wave[14]);
  assert.equal(plan(wave).action, 'blast_cover');
  assert.equal(plan([wave[0], wave[15]]).target.entity, wave[15]);
  assert.equal(plan(wave.slice(0, 4)).action, 'melee');
  for (let i = 1; i <= 3; i++) assert.equal(plan(wave.slice(0, i)).action, 'melee');
  assert.equal(plan([wave[0]], 8).action, 'melee');
  const archers = wave.slice(10, 13);
  assert.equal(plan(archers).action, 'bow');
  // Mixed crossfire still needs a wall while a melee group is advancing.
  const volley = [...archers, mob('zombie', 10, 22), mob('zombie', 11, 23), mob('zombie', 12, 24)];
  assert.equal(plan(volley).action, 'wall');
  const opening = wave.map((e, i) => mob(e.name, 12 + i % 8, i));
  assert.equal(plan(opening).action, 'pillar');
  assert.equal(decideTactics(scan(opening), { canBuild: true, health: 20, canShoot: false }).action, 'wall');
  const uphill = mob('creeper', 2, 30);
  uphill.position = uphill.position.offset(0, -3, 0);
  assert.equal(scan([uphill])[0].danger, false);
  uphill.metadata[16] = 1;
  assert.equal(scan([uphill])[0].danger, true);
  uphill.metadata[16] = -1;
  uphill.position = uphill.position.offset(0, 1, 0);
  assert.equal(scan([uphill])[0].danger, true);
  const run = async (list, ms) => {
    scan(list);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
      await assert.rejects(defendNearbyHostiles(bot, { signal: controller.signal }), { name: 'AbortError' });
      assert.equal(controls.size, 0);
    } finally { clearTimeout(timer); }
  };
  map.clear();
  await run(volley, 170);
  assert.deepEqual(placements.slice(-2), [new Vec3(1, 24, 0), new Vec3(1, 25, 0)]);
  map.clear();
  await run(wave.slice(0, 2), 1550);
  assert.ok(attacks.length >= 2);
  assert.ok(attacks.every(a => a.held === items[0] && !a.sprint));
  assert.equal(bot.inventory.slots[45].name, 'totem_of_undying');
  for (let i = 1; i < attacks.length; i++) assert.ok(attacks[i].time - attacks[i - 1].time >= 625);
  assert.ok(equipped.every(it => ([items[0], items[4]].includes(it) || ['totem_of_undying', 'torch', 'cobblestone', 'iron_pickaxe'].includes(it.name))));
  assert.deepEqual(commands, ['/tpa Alice']);
  // A ceiling one cell above the head leaves no room for a useful stack.
  map.clear();
  put(new Vec3(0, 27, 0), 'blackstone');
  const indoor = Object.assign(new EventEmitter(), bot, {
    entities: { 51: mob('piglin_brute', 5, 51) },
    async equip(item) { this.heldItem = bot.heldItem = item; },
  });
  const shelter = new AbortController();
  const covering = defendNearbyHostiles(indoor, { signal: shelter.signal });
  await tick();
  shelter.abort();
  await assert.rejects(covering, { name: 'AbortError' });
  assert.deepEqual(placements.slice(-2), [new Vec3(1, 24, 0), new Vec3(1, 25, 0)]);
  assert.equal(map.get(new Vec3(1, 25, 0).toString())?.name, 'cobblestone');
  map.clear();
  const putBlock = bot.placeBlock;
  const jumper = Object.assign(new EventEmitter(), bot, {
    entity: { position: origin, onGround: true },
    setControlState(key, pressed) {
      if (key !== 'jump' || !pressed) return;
      this.entity.onGround = false;
      this.entity.position = this.entity.position.offset(0, 1.15, 0);
    },
    async equip(item) { this.heldItem = bot.heldItem = item; },
    async placeBlock(base, face) {
      assert.equal(this.entity.onGround, false);
      assert.ok(this.entity.position.y > base.position.y + 2);
      await putBlock(base, face);
      this.entity.position = this.entity.position.offset(0, -0.15, 0);
      this.entity.onGround = true;
    },
  });
  scan(wave.slice(0, 4).map(e => mob(e.name, 4.6, e.id)));
  jumper.entities = bot.entities;
  const jumping = new AbortController();
  const tower = defendNearbyHostiles(jumper, { signal: jumping.signal });
  await tick();
  jumping.abort();
  await assert.rejects(tower, { name: 'AbortError' });
  assert.deepEqual(placements.slice(-3), [24, 25, 26].map(y => new Vec3(0, y, 0)));
  map.clear();

  put(new Vec3(0, 28, 0), 'blackstone');
  const rushing = mob('piglin_brute', 5, 56);
  const pair = Object.assign(new EventEmitter(), indoor, {
    entity: { position: origin, onGround: true }, entities: { 56: rushing },
    async placeBlock(base, face) {
      await putBlock(base, face);
      rushing.position = origin.offset(0.8, 0, 0);
    },
  });
  const stacking = new AbortController();
  const finish = defendNearbyHostiles(pair, { signal: stacking.signal });
  await tick();
  stacking.abort();
  await assert.rejects(finish, { name: 'AbortError' });
  assert.equal(pair.entity.position.y, 24);
  assert.deepEqual(placements.slice(-2), [new Vec3(1, 24, 0), new Vec3(1, 25, 0)]);
  assert.equal(pair.heldItem, items[0]);
  map.clear();

  // Use normal food above the emergency apple threshold.
  bot.health = 14;
  scan([mob('zombie', 9, 2)]);
  const eating = new AbortController();
  const meal = defendNearbyHostiles(bot, { signal: eating.signal });
  await new Promise(resolve => setTimeout(resolve, 180));
  assert.equal(uses.at(-1)?.name, 'bread');
  scan([mob('creeper', 4, 3)]);
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(uses.at(-1)?.name, 'bread', 'a rescan must not switch hands while eating');
  eating.abort();
  await assert.rejects(meal, { name: 'AbortError' });
  assert.equal(uses.at(-1), 'release');
  bot.health = 20;
  items.push({ name: 'bow', slot: 25 });
  // Model an arrow interrupting the fourth ascent before the jump cooldown
  // expires. No placement is legal until the feet are above the new block.
  scan(opening);
  let jumps = 0;
  const climber = Object.assign(new EventEmitter(), jumper, {
    // Test the fourth jump outside the Nether's three-block ground-combat cap.
    game: { dimension: 'overworld' },
    entity: { position: origin, onGround: true }, entities: bot.entities, health: 20, heldItem: null,
  });
  const jump = jumper.setControlState;
  climber.setControlState = (key, pressed) => {
    if (key === 'jump' && pressed && ++jumps === 4) {
      setTimeout(() => jump.call(climber, key, pressed), 600);
    } else jump.call(climber, key, pressed);
  };
  const high = new AbortController();
  climber.placeBlock = async (base, face) => {
    await jumper.placeBlock.call(climber, base, face);
    if (jumps === 5) high.abort();
  };
  const climb = defendNearbyHostiles(climber, { signal: AbortSignal.any([high.signal, AbortSignal.timeout(2000)]) });
  await assert.rejects(climb, { name: 'AbortError' });
  assert.equal(jumps, 5);
  assert.deepEqual(placements.slice(-5), Array.from({ length: 5 }, (_, i) => new Vec3(0, 24 + i, 0)));
  map.clear();

  // A skeleton crossing a ledge disappears from the visible scan. Reacquire
  // only a previously seen, still loaded enemy. Never attack through rock.
  const fallen = mob('skeleton', 14, 31);
  const unseen = mob('zombie', 1, 32);
  const ledge = Object.assign(new EventEmitter(), bot, {
    health: 20, food: 20, entities: { 31: fallen, 32: unseen },
    async equip(item) { this.heldItem = item; },
    pathfinder: { setGoal: goal => assert.equal(goal, null) },
    attack: () => assert.fail('attack without sight'),
    setQuickBarSlot() {}, quickBarSlot: 0,
  });
  const lost = new AbortController();
  let tracked, scans = 0;
  const seek = runTacticalCombat(ledge, {
    signal: AbortSignal.any([lost.signal, AbortSignal.timeout(1800)]),
    scan() {
      if (!scans++) return [{ entity: fallen, ranged: true, d: 14 }];
      fallen.position = origin.offset(19, -9, 0);
      return [];
    },
    chase(enemy) { tracked = enemy; queueMicrotask(() => lost.abort()); },
    plainBow: item => !item.enchants,
  });
  await assert.rejects(seek, { name: 'AbortError' });
  assert.equal(tracked, fallen);
  assert.equal(controls.size, 0);
  scan(archers.map(e => ({ ...e, name: 'pillager' })));
  const archer = Object.assign(new EventEmitter(), bot, {
    async equip(item) { this.heldItem = bot.heldItem = item; },
    quickBarSlot: 0, setQuickBarSlot(slot) { this.quickBarSlot = slot; },
  });
  put(new Vec3(0, 23, 3), 'lava');
  const shot = defendNearbyHostiles(archer, { protectPlayer: 'Alice', signal: AbortSignal.timeout(1500) });
  await tick();
  assert.equal(uses.at(-1), items.find(i => i.name === 'bow' && i.enchants));
  assert.ok(controls.has('left') && !controls.has('right'));
  archer.players.Alice.entity = null;
  await assert.rejects(shot, { name: 'AbortError' });
  assert.equal(archer.quickBarSlot, 1);
  assert.deepEqual(commands, ['/tpa Alice', '/tpa Alice']); // separate sessions
  assert.equal(controls.size, 0);

  // Regular iron_sword (no norman_sword) + holding iron_pickaxe: must keep iron_helmet, switch to iron_sword, and attack.
  const regularPick = { name: 'iron_pickaxe', slot: 36 };
  const regularSword = { name: 'iron_sword', slot: 37 };
  const regularSlots = [];
  regularSlots[5] = { name: 'iron_helmet' };
  const regularAttacks = [];
  const regularZombie = mob('zombie', 2.0, 91);
  const regularCtrl = new AbortController();
  const regularBot = Object.assign(new EventEmitter(), bot, {
    entity: { position: origin, onGround: true, velocity: new Vec3(0, 0, 0) },
    health: 20, food: 20, heldItem: regularPick,
    entities: { 91: regularZombie },
    inventory: { items: () => [regularPick, regularSword], slots: regularSlots, emptySlotCount: () => 5 },
    async equip(item) { this.heldItem = item; },
    unequip: () => assert.fail('must not strip existing iron_helmet'),
    attack: e => { regularAttacks.push({ e, held: regularBot.heldItem?.name }); regularZombie.metadata[9] = 0; regularCtrl.abort(); },
  });
  await assert.rejects(
    defendNearbyHostiles(regularBot, { signal: AbortSignal.any([regularCtrl.signal, AbortSignal.timeout(2500)]) }),
    { name: 'AbortError' }
  );
  assert.ok(regularAttacks.length >= 1 && regularAttacks[0]?.held === 'iron_sword', 'must switch from pickaxe to iron_sword and attack');

  // Surface follow mode must proactively guard against hostiles within 16 blocks (not just 8 blocks).
  const surfacePos = new Vec3(0.5, 70, 0.5);
  const surfaceOwner = { position: surfacePos.offset(-2, 0, 0) };
  let surfaceLabel = null;
  const surfaceBot = Object.assign(new EventEmitter(), bot, {
    entity: { position: surfacePos, onGround: true },
    players: { Alice: { entity: surfaceOwner } },
    entities: { 92: { name: 'skeleton', id: 92, position: surfacePos.offset(12, 0, 0), metadata: {} } },
    blockAt: p => ({ position: p, name: p.y < 70 ? 'grass_block' : 'air', light: 0, skyLight: 15, boundingBox: p.y < 70 ? 'block' : 'empty' }),
  });
  const surfacePartner = attachMiningPartner(surfaceBot, {
    getWork: () => ({ mode: 'follow', actor: 'Alice' }),
    isAvailable: () => true,
    resumeFollow: () => {},
    runTask(kind) { surfaceLabel = kind; return Promise.resolve(); },
    say: () => {},
  });
  try {
    // 玩家列表引用暂时为空，附近实体仍足以确认主人并继续护卫。
    surfaceBot.players.Alice = { uuid: 'owner-id', entity: null };
    surfaceBot.entities[990] = { ...surfaceOwner, username: 'Alice', type: 'player', uuid: 'owner-id' };
    surfacePartner.tick();
    assert.equal(surfaceLabel, 'guard', 'follow mode on surface must proactively guard against skeleton 12 blocks away');
  } finally {
    surfacePartner.stop();
  }

  for (const file of ['tacticalCombat.js', 'miningPartner.js', 'companionSafety.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(BOT_ROOT, 'src', file), 'utf8'),
      /\/(?:minecraft:)?(?:give|effect|summon|setblock|item|millgear)\b/i);
  }
  return { shieldLifecycle: true, ownerFence: 128, interruptedDig: true, spawnerProtected: true, invitations: messages.length,
    wave: wave.length, swordCooldownMs: 625, survivalOnly: true, interruptedStack: jumps, ledgeRecovery: true };
}

async function checkIssue100Combat() {
  const registry = minecraftData('1.21.11');
  const origin = new Vec3(0.5, 64, 0.5);
  const mob = (name, d, id = 1, y = 0) => ({
    name, id, position: origin.offset(d, y, 0), metadata: {}, velocity: new Vec3(0, 0, 0),
  });
  const bottle = (potionId = 36, slot = 12) => ({
    name: 'potion', slot, componentMap: new Map([['potion_contents', { type: 'potion_contents', data: { potionId } }]]),
  });
  const apple = { name: 'enchanted_golden_apple', slot: 15 };
  const sword = { name: 'iron_sword', slot: 16, custom_data: { 'geminicat:mill_gear': 'norman_sword' } };
  const power = { name: 'bow', enchants: [{ name: 'power', lvl: 4 }], slot: 17 };
  const kit = [sword, { name: 'bow', slot: 18 }, power, { name: 'arrow', slot: 19 },
    { name: 'netherrack', slot: 20 }, { name: 'cobblestone', slot: 21 }, { name: 'iron_pickaxe', slot: 22 }];
  const commands = [], used = [], placed = [], dug = [], dugAt = [], digTools = [], equips = [], controls = new Set();
  let jumpsWithBlocks = 0, cancelledDraws = 0;
  const terrain = new Map();
  let items = [], consuming = false;
  const bot = {
    username: 'TrialCat', version: '1.21.11', registry, players: {}, game: {}, health: 20, food: 20,
    entity: { position: origin, effects: {}, onGround: true }, entities: {}, world: { raycast: () => null },
    inventory: { slots: [], items: () => items, emptySlotCount: () => 10 },
    blockAt(p) {
      const position = p.floored();
      const name = terrain.get(position.toString()) ?? (position.y < 64 ? 'stone' : 'air');
      return { name, position, boundingBox: registry.blocksByName[name].boundingBox };
    },
    chat(command) { commands.push(command); },
    async lookAt(point) { this.aim = point; },
    async equip(item) {
      assert.equal(consuming, false, 'interrupted consume');
      equips.push(item);
      this.heldItem = item;
    },
    async consume() {}, // false completion on the slot acknowledgement
    async placeBlock(base, face) {
      const cell = base.position.plus(face);
      placed.push(cell);
      terrain.set(cell.toString(), this.heldItem.name);
      if (controls.has('jump')) {
        this.entity.position = cell.offset(0.5, 1, 0.5);
        this.entity.onGround = true;
      }
    },
    async dig(block) {
      dug.push(block.name);
      dugAt.push(block.position);
      digTools.push(this.heldItem?.name);
      terrain.delete(block.position.toString());
      if (block.position.equals(this.entity.position.floored().offset(0, -1, 0))) this.entity.position = this.entity.position.offset(0, -1, 0);
    },
    setControlState(key, pressed) {
      if (pressed) controls.add(key);
      else controls.delete(key);
      if (key === 'jump' && pressed && ['cobblestone', 'netherrack'].includes(this.heldItem?.name)) {
        jumpsWithBlocks++;
        this.entity.onGround = false;
        this.entity.position = this.entity.position.offset(0, 1.15, 0);
      }
    },
    clearControlStates() { controls.clear(); },
    pathfinder: { setGoal() {}, setMovements() {} },
    activateItem() {
      const item = this.heldItem;
      if (item.name === 'bow') return used.push(item);
      consuming = true;
      this.useTimer = setTimeout(() => {
        assert.equal(this.heldItem, item);
        items.splice(items.indexOf(item), 1);
        used.push(item);
        if (item.name === 'potion') this.entity.effects[4] = { id: 4, duration: 1800 };
        if (item.name === 'cooked_beef') this.food = 20;
      }, this.useDuration ?? 160);
    },
    deactivateItem() {
      clearTimeout(this.useTimer);
      consuming = false;
    },
    quickBarSlot: 0, setQuickBarSlot(slot) { this.quickBarSlot = slot; cancelledDraws++; },
  };
  const scan = list => {
    bot.entities = Object.fromEntries(list.map(e => [e.id, e]));
    return nearbyThreats(bot, 20);
  };
  const plan = (list, options = {}) => decideTactics(scan(list), {
    health: 20, canBuild: true, canShoot: true, hazard: combatHazard(bot), ...options,
  });
  const potionCommand = '/minecraft:give TrialCat minecraft:potion[minecraft:potion_contents={potion:"minecraft:strong_strength"}] ';
  const appleCommand = '/minecraft:give TrialCat minecraft:enchanted_golden_apple 1';
  assert.equal(combatPotion(bottle()), 'strong_strength');
  const named = { name: 'potion', components: [{ type: 'potion_contents', data: { potion: 'minecraft:strong_strength' } }] };
  assert.equal(combatPotion(named), 'strong_strength');
  const stoneGive = '/minecraft:give TrialCat minecraft:stone_pickaxe 1';
  const ironGive = '/minecraft:give TrialCat minecraft:iron_pickaxe 1';
  const miningPick = { name: 'wooden_pickaxe', slot: 30 };
  for (const [iron, chest, unlocked, armor, pick, expected] of [
    [63, 0, false, null, null, stoneGive],
    [64, 0, false, null, null, ironGive],
    [55, 9, false, null, null, ironGive],
    [0, 0, true, null, null, ironGive],
    [0, 0, false, 'norman_helmet', null, ironGive],
    [0, 0, false, 'diamond_helmet', null, ironGive],
    [64, 0, true, null, miningPick, null],
    [0, 0, false, null, { name: 'netherite_pickaxe' }, null],
  ]) {
    commands.length = 0;
    items = [{ name: 'iron_ingot', count: iron }, bottle(), ...(pick ? [pick] : [])];
    const miner = { ...bot, inventory: { ...bot.inventory, slots: { 5: armor && { name: armor } } },
      _opKitContext: { baseState: { isIronKitUnlocked: () => unlocked, getAggregatedChestItems: () => ({ iron_ingot: chest }) } } };
    const battle = {};
    supplyCombatItems(miner, battle, false);
    supplyCombatItems(miner, battle, false);
    supplyCombatItems(miner, {}, false);
    assert.deepEqual(commands, expected ? [expected] : []);
  }
  for (const [initial, boss, expected] of [
    [[], false, [potionCommand + 1]], [[named], false, []], [[bottle(34)], false, [potionCommand + 1]],
    [[], true, [potionCommand + 3, appleCommand]], [[named, apple], true, [potionCommand + 2]],
    [[bottle(), named, bottle(), apple], true, []],
  ]) {
    items = [...initial, miningPick];
    commands.length = 0;
    const ledger = {}, actor = { ...bot };
    supplyCombatItems(actor, ledger, boss);
    items = [miningPick];
    supplyCombatItems(actor, ledger, boss);
    assert.deepEqual(commands, expected);
  }
  const ledger = {}, reentry = { ...bot };
  supplyCombatItems(reentry, ledger, false);
  supplyCombatItems(reentry, {}, false);
  supplyCombatItems(reentry, {}, true);
  supplyCombatItems(reentry, {}, true);
  assert.deepEqual(commands, [potionCommand + 1, potionCommand + 2, appleCommand]);
  commands.length = 0;
  bot.health = 0;
  supplyCombatItems(bot, {}, true);
  assert.deepEqual(commands, []);
  bot.health = 20;
  items = [];
  const respawn = Object.assign(new EventEmitter(), bot, {
    entity: { id: 8001, effects: {} }, inventory: Object.assign(new EventEmitter(), bot.inventory),
  });
  supplyCombatItems(respawn, {}, false);
  supplyCombatItems(respawn, {}, false);
  assert.equal(respawn.listenerCount('death'), 1);
  respawn.emit('death');
  respawn.emit('spawn');
  supplyCombatItems(respawn, {}, false);
  respawn.entity.id++;
  supplyCombatItems(respawn, {}, false);
  respawn.inventory.emit('updateSlot', 12, bottle(), null);
  await Promise.resolve();
  supplyCombatItems(respawn, {}, false);
  assert.deepEqual(commands, Array(3).fill([potionCommand + 1, stoneGive]).flat());
  respawn.inventory.emit('updateSlot', 16, sword, null);
  await Promise.resolve();
  supplyCombatItems(respawn, {}, false);
  assert.deepEqual(commands, Array(4).fill([potionCommand + 1, stoneGive]).flat());
  items = [miningPick];
  commands.length = 0;
  const longFight = {}, survivor = { ...bot };
  const realClock = Date.now;
  try {
    supplyCombatItems(survivor, longFight, false);
    Date.now = () => realClock() + 91760;
    supplyCombatItems(survivor, longFight, false);
    assert.deepEqual(commands, [potionCommand + 1]);
    supplyCombatItems(survivor, longFight, true);
    assert.deepEqual(commands, [potionCommand + 1, potionCommand + 2, appleCommand]);
    Date.now = () => realClock() + 190000;
    supplyCombatItems(survivor, longFight, true);
    assert.equal(commands.length, 3);
    supplyCombatItems(survivor, {}, false);
    assert.equal(commands[3], potionCommand + 1);
  } finally { Date.now = realClock; }
  commands.length = 0;
  const activeStrength = { ...bot, entity: { effects: { 4: { duration: 80 } } } };
  supplyCombatItems(activeStrength, {}, false);
  assert.deepEqual(commands, []);
  for (const name of ['warden', 'evoker', 'vex', 'ravager', 'vindicator', 'pillager', 'illusioner', 'breeze', 'bogged']) {
    assert.ok(isEngageableHostile(mob(name, 8)), name);
  }
  const brute = mob('piglin_brute', 6);
  const skeleton = mob('wither_skeleton', 7, 2);
  const blaze = mob('blaze', 9, 3);
  const low = { pillarHeight: 0 };
  assert.equal(plan([brute], low).action, 'wall');
  assert.equal(plan([mob('piglin_brute', 2)], low).action, 'melee');
  assert.equal(plan([mob('piglin_brute', 2)], { ...low, health: 8, canEat: true }).action, 'melee');
  assert.equal(plan([mob('piglin_brute', 2)], { ...low, health: 8, canEat: true, countered: true }).action, 'eat');
  assert.equal(plan([mob('piglin_brute', 4.2)], { ...low, health: 10 }).action, 'melee');
  assert.equal(plan([brute], { ...low, retreatMs: 1300 }).action, 'melee');
  bot.world.raycast = () => ({ position: new Vec3(1, 65, 0) });
  assert.equal(plan([brute], low).action, 'flank');
  assert.equal(scan([brute])[0].blocked, true);
  bot.world.raycast = () => null;
  for (const dy of [2, 3]) assert.equal(scan([mob('piglin_brute', 1, 1, -dy)])[0].belowPerch, dy === 3);
  assert.equal(plan([skeleton, blaze], low).action, 'lintel');
  assert.equal(plan([skeleton, blaze], { ...low, canBuild: false }).target.entity, blaze);
  assert.equal(plan([skeleton, blaze], { ...low, health: 12, withered: true, canEat: true }).action, 'eat');
  const wave = [...Array(10).fill('zombie'), ...Array(3).fill('skeleton'), 'creeper', 'creeper', 'spider', 'spider']
    .map((name, id) => mob(name, 12, id));
  assert.equal(plan(wave, low).action, 'wall');
  wave[13].position = origin.offset(2, 0, 0);
  wave[13].metadata[16] = 1;
  assert.equal(plan(wave, low).action, 'blast_cover');
  assert.equal(plan(wave, { ...low, canShield: true }).action, 'shield');
  terrain.set(origin.offset(-2, -1, 0).floored().toString(), 'lava');
  assert.equal(safeCombatLane(bot, new Vec3(-1, 0, 0)), false);
  assert.ok(Math.abs(escapeLane(bot, scan([brute])).z - origin.z) > 1);
  terrain.clear();
  for (const name of ['ghast', 'wither', 'blaze', 'end_crystal', 'ender_dragon']) {
    const limit = name.startsWith('end') || name === 'ghast' ? 128 : 64;
    assert.equal(scan([mob(name, limit)]).length, 1);
    assert.equal(scan([mob(name, limit + 0.1)]).length, 0);
  }
  for (const name of ['cobblestone', 'cobbled_deepslate', 'blackstone', 'stone_bricks', 'polished_blackstone_bricks']) {
    assert.equal(tacticalBlock(['netherrack', 'oak_planks', 'dirt', name].map(name => ({ name })), true).name, name);
  }
  const ghasts = Array.from({ length: 9 }, (_, id) => mob('ghast', 122 - 8 * id, id));
  assert.equal(scan(ghasts).length, 9);
  const air = [...ghasts, ...Array.from({ length: 22 }, (_, i) => ({
    ...mob(i < 5 ? 'piglin' : 'zombified_piglin', 10, i + 10), isAngry: true,
    equipment: [{ name: i < 5 ? 'crossbow' : 'golden_sword' }],
  }))];
  assert.equal(scan(air).length, 31);
  assert.equal(plan(air).action, 'pillar');
  assert.equal(plan(ghasts.slice(0, 2), { nether: true }).action, 'pillar');
  assert.equal(plan([mob('ghast', 30), ...Array.from({ length: 5 }, (_, i) =>
    mob('skeleton', 16, i + 10))], { nether: true }).action, 'pillar');
  assert.equal(plan(air, { canBuild: false }).target.entity.name, 'piglin');
  assert.equal(plan(ghasts).action, 'approach');
  assert.equal(plan([mob('ghast', 40)]).action, 'bow');
  assert.equal(plan([mob('zombified_piglin', 1), ...ghasts]).action, 'approach', 'neutral piglins stay neutral');
  const stacked = { ...mob('zombified_piglin', 1, 105, -3), height: 1.95, isAngry: true };
  assert.equal(plan([...air, stacked], { elevated: true }).target.entity, stacked);
  assert.equal(plan([...air, stacked], { elevated: true }).action, 'melee');
  const ball = mob('fireball', 2, 77, 1);
  ball.velocity.x = -1;
  assert.equal(plan([...ghasts, ball]).action, 'parry');
  ball.velocity.x = 1;
  assert.equal(plan([...ghasts, ball]).action, 'approach');
  const ghast = mob('ghast', 60, 88, 20);
  ghast.velocity.z = 0.1;
  const eye = origin.offset(0, 1.62, 0);
  let arrow = eye.offset(0, -0.1, 0);
  let velocity = bowAim(bot, scan([ghast])[0]).minus(eye).normalize().scaled(3);
  let miss = Infinity;
  for (let tick = 1; tick <= 35; tick++) {
    const delta = ghast.position.offset(0, 2, 0.1 * tick).minus(arrow);
    const fraction = Math.max(0, Math.min(1, delta.dot(velocity) / velocity.dot(velocity)));
    miss = Math.min(miss, delta.minus(velocity.scaled(fraction)).norm());
    arrow = arrow.plus(velocity);
    velocity = velocity.scaled(0.99).offset(0, -0.05, 0);
  }
  assert.ok(miss < 0.2, 'moving ghast center missed by ' + miss);

  const wither = mob('wither', 12, 101);
  wither.metadata = { 9: 100, 19: 180 };
  assert.equal(plan([wither]).action, 'sprint');
  items = [apple];
  wither.metadata[19] = 30;
  assert.equal(combatConsumable(bot, scan([wither]), {}), undefined);
  wither.metadata = { 9: 151, 19: 0 };
  assert.equal(combatConsumable(bot, scan([wither]), {}), apple);
  assert.equal(plan([wither]).action, 'bow');
  wither.position = origin.offset(4, 0, 0);
  assert.equal(plan([wither]).action, 'bow');
  wither.position = origin.offset(5, 0, 0);
  assert.equal(plan([wither], { health: 14, canEat: true }).action, 'eat');
  assert.equal(plan([wither], { health: 16, canEat: true, withered: true }).action, 'eat');
  wither.position = origin.offset(6.5, 0, 0);
  assert.equal(plan([wither]).action, 'bow');
  wither.position = origin.offset(17, 0, 0);
  assert.equal(plan([wither]).action, 'bow');
  wither.metadata[9] = 150;
  assert.equal(plan([wither]).action, 'melee');
  const dragon = mob('ender_dragon', 3, 201);
  const crystal = mob('end_crystal', 35, 202, 12);
  crystal.metadata[9] = 0; // show_bottom, not health
  assert.equal(bossPhase(dragon), 'perched');
  assert.equal(plan([dragon, crystal]).target.entity, dragon);
  dragon.position = origin.offset(20, 15, 0);
  assert.equal(plan([dragon, crystal]).target.entity, crystal);
  assert.equal(plan([dragon, mob('end_crystal', 8, 203)]).action, 'sprint');
  const cloud = mob('area_effect_cloud', 1, 204);
  cloud.metadata[8] = 4;
  assert.equal(plan([dragon, cloud, crystal]).target.entity, cloud);
  assert.equal(combatLanding(bot, origin.floored()), false);
  assert.equal(plan([dragon, mob('dragon_fireball', 3, 205)]).action, 'dodge');
  dragon.metadata[16] = 8;
  dragon.position = origin.offset(11, 0, 0);
  assert.equal(plan([dragon]).action, 'dodge');
  dragon.metadata[16] = 0;
  assert.equal(plan([dragon]).action, 'bow');
  dragon.metadata[16] = 5;
  assert.equal(plan([dragon, crystal]).action, 'melee');
  items = [bottle(), apple, bottle(12)];
  const regular = scan([brute]);
  for (const effect of [{ id: 4 }, { id: 5 }, { name: 'minecraft:strength' }]) {
    bot.entity.effects = { active: effect };
    assert.equal(combatConsumable(bot, regular, {}), undefined);
  }
  bot.entity.effects = {};
  assert.equal(combatPotion(combatConsumable(bot, scan([blaze]), {})), 'long_fire_resistance');
  for (const drunk of [0, 1, 2]) assert.equal(combatConsumable(bot, scan([dragon]), { drunk }), items[0]);
  assert.equal(combatConsumable(bot, scan([dragon]), { drunk: 3 }), undefined);
  bot.health = 6;
  assert.equal(combatConsumable(bot, regular, {}), apple);
  bot.health = 20;

  // Full slots must not spend the supply quota. Missing acknowledgements
  // allow bounded pick retries, sharing the on-demand cooldown.
  {
    const sent = [], book = {};
    let free = 0;
    const supplier = { ...bot, chat: msg => sent.push(msg), inventory: {
      items: () => [], slots: [], emptySlotCount: () => free,
    } };
    supplyCombatItems(supplier, book, false);
    assert.equal(sent.length, 0);
    free = 3;
    supplyCombatItems(supplier, book, false);
    assert.deepEqual(sent, [potionCommand + 1, stoneGive]);
    const real = Date.now;
    try {
      for (const delta of [5200, 5600, 10600, 18000]) {
        Date.now = () => real() + delta;
        supplyCombatItems(supplier, book, false);
      }
    } finally { Date.now = real; }
    assert.deepEqual(sent, [potionCommand + 1, stoneGive, stoneGive, stoneGive]);
  }

  // A heldItemChanged event may resolve consume() at t=0. Neither it nor
  // an unrelated inventory packet is evidence of a server-side item use.
  const failedUse = {}, testBottle = bottle();
  items = [testBottle];
  let activatedAt, releasedAt;
  const fastAck = {
    ...bot, async consume() {}, activateItem() { activatedAt = Date.now(); },
    deactivateItem() { releasedAt = Date.now(); },
  };
  assert.equal(await consumeCombatItem(fastAck, testBottle, failedUse, AbortSignal.timeout(4000)), false);
  assert.deepEqual(failedUse, {});
  assert.ok(releasedAt - activatedAt >= 2150);
  const confirmedUse = {};
  bot.useDuration = 1600;
  const drinking = consumeCombatItem(bot, testBottle, confirmedUse, AbortSignal.timeout(4000));
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(consuming, true);
  assert.deepEqual(confirmedUse, {});
  assert.equal(await drinking, true);
  assert.equal(confirmedUse.drunk, 1);
  assert.equal(consuming, false);
  bot.entity.effects = {};
  used.length = 0;
  delete bot.useDuration;

  // Exercise actual hand, movement, and attack transitions in the controller.
  const until = async (list, done, options = {}, timeout = 3000, actor = bot) => {
    scan(list);
    actor.entities = bot.entities;
    const stop = new AbortController();
    let success = false;
    let failure;
    const timer = setInterval(() => {
      try { if (done()) { success = true; stop.abort(); } }
      catch (err) { failure = err; stop.abort(); }
    }, 10);
    try {
      await assert.rejects(defendNearbyHostiles(actor, {
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(timeout)]), ...options,
      }), { name: 'AbortError' });
      if (failure) throw failure;
      assert.equal(success, true, 'timed out on ' + JSON.stringify({
        name: list[0].name, id: list[0].id, pos: bot.entity.position, held: bot.heldItem?.name,
        placed: placed.length, attacks: attacks.length, jumpsWithBlocks,
      }));
      assert.equal(controls.size, 0);
    } finally { clearInterval(timer); }
  };
  items = [...kit];
  for (const dx of [-1, 0, 1]) for (const dz of [-1, 0, 1]) {
    terrain.set(origin.offset(dx, 3, dz).floored().toString(), 'bedrock');
  }
  const attacks = [];
  bot.attack = function (e) { attacks.push([e.id, this.heldItem.name]); };
  bot.health = 9;
  await until([mob('piglin_brute', 2, 67), mob('piglin_brute', 2.5, 68)],
    () => attacks.length > 0, { autoCombatSupplies: false });
  assert.deepEqual(attacks.shift(), [67, 'iron_sword']);
  bot.health = 20;
  await until([skeleton], () => placed.length >= 3, { autoCombatSupplies: false });
  assert.deepEqual(commands, []);
  assert.ok(placed.every(p => p.y === 66));
  terrain.clear();
  placed.length = 0;
  await until(air, () => placed.length >= 4);
  assert.deepEqual(commands, [potionCommand + 1]);
  assert.deepEqual(placed.slice(0, 4), [64, 65, 66, 67].map(y => new Vec3(0, y, 0)));
  assert.deepEqual(placed[4], new Vec3(1, 67, 0), 'extend the top toward the largest ghast cluster');
  assert.ok(placed.every(p => bot.blockAt(p).name === 'cobblestone'));
  bot.entity.position = origin;
  terrain.clear();
  const steak = { name: 'cooked_beef', slot: 24 };
  items = [...kit, steak];
  wither.metadata[9] = 230;
  wither.position = origin.offset(5, 0, 0);
  bot.health = 16;
  bot.food = 17;
  bot.entity.effects = { 19: { id: 19, duration: 60 } };
  bot.useDuration = 1600;
  const skull = mob('wither_skull', 3, 999, 1);
  skull.velocity.x = -0.5;
  let ranWhileEating = false;
  await until([wither, skull], () => {
    ranWhileEating ||= consuming && controls.has('forward') && controls.has('sprint');
    return bot.food === 20 && !consuming;
  }, { autoCombatSupplies: false });
  assert.ok(ranWhileEating && used.includes(steak));
  delete bot.useDuration;
  bot.entity.effects = {};
  bot.health = 20;
  wither.position = origin.offset(6.5, 0, 0);
  await until([wither], () => used.includes(power), { autoCombatSupplies: false });
  wither.position = origin.offset(17, 0, 0);
  // 激怒的末影人必须识别为敌对目标，和平末影人忽略
  const calmEnderman = mob('enderman', 4, 290);
  assert.equal(scan([calmEnderman]).length, 0);
  calmEnderman.metadata[16] = 123;
  assert.equal(scan([calmEnderman]).length, 0, 'carrying a block is not aggression');
  calmEnderman.metadata[17] = true;
  assert.equal(scan([calmEnderman]).length, 1);
  for (const immune of [calmEnderman, mob('breeze', 8, 291)]) {
    assert.equal(plan([immune]).action, 'melee');
    assert.equal(plan([immune, mob('witch', 12, 292)], { elevated: true }).target.entity.name, 'witch');
  }
  assert.equal(plan([mob('breeze', 2), mob('witch', 12, 292)]).action, 'melee');
  assert.equal(plan(Array.from({ length: 6 }, (_, i) => mob('phantom', 8 + i, 310 + i, 6))).action, 'bow');
  for (const name of ['wind_charge', 'breeze_wind_charge']) {
    const charge = mob(name, 5, 293, 1);
    scan([charge]);
    charge.velocity.x = -1;
    assert.equal(combatHazard(bot).action, 'parry');
    charge.velocity.x = 1;
    assert.equal(combatHazard(bot), undefined);
  }
  used.length = 0;
  const regularEnemy = mob('zombie', 11, 300);
  items = [...kit, bottle()];
  await until([regularEnemy], () => used.some(it => it.name === 'potion'));
  assert.deepEqual(commands, [potionCommand + 1], 'existing bottle should cover the new encounter');
  await until([regularEnemy], () => used.some(it => it.name === 'bow'));
  assert.deepEqual(commands, [potionCommand + 1], 'retry after drinking must not reissue');
  for (const boss of [wither, dragon]) {
    commands.length = used.length = attacks.length = 0;
    bot.entity.effects = {};
    items = [...kit];
    bot.chat = command => {
      commands.push(command);
      if (command === appleCommand) items.push(apple);
      if (command === potionCommand + 3) items.push(bottle(), bottle(36, 13), bottle(36, 14));
    };
    if (boss === wither) boss.metadata[9] = 300;
    else boss.metadata[16] = 0;
    await until(boss === dragon ? [boss, crystal] : [boss], () => {
      if (used.includes(power)) {
        boss.position = origin.offset(2, 0, 0);
        if (boss === wither) boss.metadata[9] = 150;
        else boss.metadata[16] = 6;
      }
      return attacks.length > 0;
    }, {}, 3500, { ...bot });
    assert.deepEqual(commands, [potionCommand + 3, appleCommand]);
    assert.equal(used[0].name, 'potion');
    assert.equal(used.includes(apple), boss === wither);
    assert.ok(used.includes(power));
    assert.deepEqual(attacks[0], [boss.id, 'iron_sword']);
  }
  const caged = mob('end_crystal', 3, 303, 3);
  for (const y of [67, 68]) terrain.set(new Vec3(1, y, 0).toString(), 'iron_bars');
  assert.deepEqual(cageRoute(bot, caged).base, origin.floored());
  assert.equal(cageRoute(bot, caged).groundY, 64);
  await until([caged], () => {
    stepToFloor();
    return dug.length >= 2 && bot.entity.position.y === 64 && !controls.has('forward');
  }, { autoCombatSupplies: false });
  assert.deepEqual(dug, ['iron_bars', 'iron_bars']);
  bot.entity.position = origin;
  terrain.delete(origin.floored().toString());
  assert.equal(plan([caged]).action, 'sprint', 'do not detonate a nearby crystal after descent');

  // A stationary path can still report isMoving=true. Reissue the same
  // goal and verify a real movement pulse, including the jump.
  const distant = mob('end_crystal', 17, 502, 6);
  for (const y of [70, 71]) terrain.set(new Vec3(15, y, 0).toString(), 'iron_bars');
  const goals = [];
  bot.pathfinder.isMoving = () => true;
  bot.pathfinder.setGoal = goal => goals.push(goal);
  await until([distant], () => goals.filter(Boolean).length >= 2 &&
    controls.has('forward') && controls.has('jump'), { autoCombatSupplies: false });
  const firstPath = goals.findIndex(Boolean);
  assert.ok(goals[firstPath].rangeSq >= 1 && goals[firstPath + 1] === null && goals[firstPath + 2]);
  terrain.clear();
  const escape = {};
  cloud.position = origin.offset(4.7, 0, 0);
  cloud.metadata[8] = 1;
  scan([dragon, cloud]);
  assert.equal(combatHazard(bot, escape).entity, cloud);
  cloud.position = origin.offset(6.4, 0, 0);
  assert.equal(combatHazard(bot, escape).entity, cloud);
  cloud.position = origin.offset(6.5, 0, 0);
  assert.equal(combatHazard(bot, escape), undefined);
  cloud.position = origin.offset(3, 0, 0);
  sword.slot = 40;
  bot.inventory.slots[40] = sword;
  dragon.position = origin.offset(14, 10, 0);
  dragon.metadata[16] = 0;
  used.length = 0;
  await until([dragon], () => {
    if (used.includes(power)) bot.entities[cloud.id] = cloud;
    return used.includes(power) && controls.has('forward') && controls.has('sprint') && bot.aim.x < origin.x;
  }, { autoCombatSupplies: false });
  assert.equal(bot.quickBarSlot, 4, 'cancelled bow should switch to the sword');
  const offline = { autoCombatSupplies: false };
  const cell = (x, y, z = 0) => origin.floored().offset(x, y, z);
  const put = (x, y, z, name) => terrain.set(cell(x, y, z).toString(), name);
  const resetArena = () => {
    bot.entity.position = origin;
    bot.entity.onGround = true;
    bot.health = bot.food = 20;
    bot.entity.effects = {};
    bot.world.raycast = () => null;
    delete bot._isProtectedBuildingBlock;
    terrain.clear();
    placed.length = dug.length = dugAt.length = attacks.length = used.length = equips.length = 0;
    jumpsWithBlocks = cancelledDraws = digTools.length = 0;
    items = [...kit];
  };

  // Combat should clear only webs that actually slow the bot. A stronger axe
  // must not replace a sword, and switching gear can invalidate the target.
  for (const mode of ['caught', 'edge', 'adjacent', 'clear', 'protected', 'refill', 'disabled', 'offline', 'moved', 'cancel']) {
    resetArena();
    const axe = { name: 'diamond_axe', slot: 21 };
    items = ['refill', 'disabled', 'offline'].includes(mode) ? [axe] : [axe, sword];
    put(1, 0, 0, 'cobweb');
    if (!['edge', 'adjacent'].includes(mode)) put(0, 0, 0, 'cobweb');
    if (mode === 'caught') put(0, 1, 0, 'cobweb');
    const stop = new AbortController();
    const issued = [];
    const actor = {
      ...bot, entities: {}, heldItem: axe, inventory: { ...bot.inventory, slots: [] },
      entity: { ...bot.entity, isInWeb: mode !== 'clear', position: mode === 'edge' ? origin.offset(0.3, 0, 0) : origin },
      _isProtectedBuildingBlock: () => mode === 'protected',
      _opKitContext: { isEnabled: () => mode !== 'disabled' },
      chat(command) {
        if (/minecraft:give .*_sword/.test(command)) {
          issued.push(command);
          items.push(sword);
        }
      },
      async equip(item) {
        this.heldItem = item;
        if (mode === 'moved') this.entity.isInWeb = false;
        if (mode === 'cancel') stop.abort();
      },
    };
    const fight = defendNearbyHostiles(actor, {
      autoCombatSupplies: mode !== 'offline', signal: stop.signal, timeoutMs: 1500,
    });
    if (mode === 'cancel') await assert.rejects(fight, { name: 'AbortError' });
    else await fight;
    assert.equal(issued.length, mode === 'refill' ? 1 : 0, mode);
    const targets = mode === 'caught' ? [cell(0, 0), cell(0, 1)] :
      mode === 'edge' ? [cell(1, 0)] : mode === 'refill' ? [cell(0, 0)] : [];
    assert.deepEqual(dugAt, targets, mode);
    assert.deepEqual(digTools, targets.map(() => 'iron_sword'), mode);
    assert.equal(terrain.has(cell(1, 0).toString()), mode !== 'edge', mode);
  }

  resetArena();
  const altarDragon = mob('ender_dragon', 4, 1401, 3);
  altarDragon.metadata[16] = 6;
  const altarBot = { ...bot, heldItem: sword };
  for (const d of [5.8, 5.81]) {
    altarDragon.position = origin.offset(d, 0, 0);
    assert.equal(scan([altarDragon])[0].reachable, d <= 5.8);
  }
  altarDragon.position = origin.offset(4, 3, 0);
  await until([altarDragon], () => attacks.length >= 2, offline, 2600, altarBot);
  assert.ok(altarBot.aim.y < altarDragon.position.y + 1);
  assert.deepEqual(attacks, [[1401, 'iron_sword'], [1401, 'iron_sword']]);

  // A one-block kite jump can transition directly to sprinting from a creeper.
  resetArena();
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) {
    if (x || z) put(x, 0, z, 'stone');
  }
  const kited = mob('warden', 9, 1500);
  let jumped = false;
  await until([kited], () => {
    if (!jumped && controls.has('jump')) {
      jumped = true;
      terrain.clear();
      delete bot.entities[kited.id];
      bot.entities[1501] = mob('creeper', 4, 1501);
    }
    return jumped && controls.has('sprint') && !controls.has('jump');
  }, offline, 2000, { ...bot, heldItem: sword });

  // Relative movement packets can leave the velocity field stale.
  for (const name of ['phantom', 'vex']) {
    resetArena();
    const flyer = mob(name, name === 'phantom' ? 40 : 12, 1502, 6);
    const archer = { ...bot };
    await until([flyer], () => {
      if (used.length && flyer.position.y === 70) flyer.position = flyer.position.offset(0, 1, 0);
      return used.length && archer.aim.y > bowAim(archer, { entity: flyer }).y + 0.2;
    }, offline, 1500, archer);
  }
  resetArena();
  const rod = { name: 'fishing_rod', slot: 11 };
  const guardSlots = [];
  guardSlots[9] = { name: 'shield', slot: 9 };
  const worker = { ...bot, username: '', heldItem: rod, players: { Alice: { entity: { position: origin } } },
    entities: { 1402: mob('zombie', 2, 1402) },
    inventory: { slots: guardSlots, items: () => [rod, sword, ...guardSlots.slice(9, 45).filter(Boolean)] },
    async equip(item, dest) {
      if (dest === 'off-hand') { guardSlots[45] = item; guardSlots[9] = null; }
      else this.heldItem = item;
    },
    async moveSlotItem(src, dst) { guardSlots[dst] = guardSlots[src]; guardSlots[src] = null; },
    attack(e) { assert.equal(this.heldItem, sword); e.isValid = false; },
  };
  followMacro(worker, 'Alice', 3, { smoothEnabled: false });
  await guardChore(worker, AbortSignal.timeout(6000));
  assert.equal(worker.heldItem, rod);
  assert.equal(guardSlots[45], null);
  assert.equal(guardSlots[9].name, 'shield');
  assert.ok(isFollowActive(worker));
  stopFollowMacro(worker);
  goals.length = 0;

  // The natural stone at the rear and a newly protected firing slit must
  // survive. The remaining slit gives a walkable exit in a single cut.
  resetArena();
  for (const x of [-1, 0, 1]) for (const z of [-1, 0, 1]) put(x, 3, z, 'blackstone');
  put(-1, 0, 0, 'stone');
  const brutes = [mob('piglin_brute', 6, 601), mob('piglin_brute', 7, 602)];
  let sealedAt;
  await until(brutes, () => {
    if (!sealedAt && placed.length >= 7) {
      sealedAt = Date.now();
      bot._isProtectedBuildingBlock = (x, y, z) => x === 1 && z === 0;
      bot.world.raycast = () => ({ position: cell(-1, 1) });
      for (const e of brutes) e.position = origin.offset(-6, 0, 0);
    }
    return dug.length > 0 && bot.heldItem === sword;
  }, offline, 5200);
  assert.ok(Date.now() - sealedAt >= 3300);
  for (const [x, z] of [[1, 0], [0, 1]]) {
    assert.ok(placed.some(p => p.equals(cell(x, 0, z))));
    assert.ok(placed.some(p => p.equals(cell(x, 2, z))));
    assert.equal(bot.blockAt(cell(x, 1, z)).name, 'air');
  }
  assert.deepEqual(dugAt, [cell(0, 0, 1)]);
  assert.equal(bot.blockAt(cell(-1, 0)).name, 'stone');
  assert.equal(bot.blockAt(cell(1, 0)).name, 'netherrack');
  assert.ok(combatLanding(bot, cell(0, 0, 1)));

  resetArena();
  put(0, 3, 0, 'stone');
  await until([mob('piglin_brute', 6, 603), mob('piglin_brute', 7, 609)], () => placed.length === 6, offline);
  assert.equal(placed.filter(p => p.y === 65).length, 2, 'two full walls without roof anchors');
  assert.equal(placed.filter(p => p.y === 64).length, 4);

  resetArena();
  for (let y = 0; y < 4; y++) put(3, y, 0, 'blackstone');
  assert.deepEqual(pillarSite(bot), { localMaxY: 68, cliff: false, height: 7 });
  assert.equal(pillarSite(bot, cell(2, 0)).cliff, true);
  put(0, 8, 0, 'stone');
  assert.equal(pillarSite(bot).height, 6, 'reserve headroom');
  terrain.delete(cell(0, 8).toString());
  const nearGhast = mob('ghast', 21, 604, 9);
  const pig = { ...mob('zombified_piglin', 1, 605), height: 1.95, isAngry: true };
  const shooter = air[9];
  const incoming = mob('fireball', 7.8, 606, 8);
  incoming.velocity.x = -1;
  let drawIndex, parried = false;
  await until([nearGhast, ...air], () => {
    if (used.length && drawIndex == null) {
      drawIndex = equips.length;
      bot.entities[pig.id] = pig;
      bot.entities[incoming.id] = incoming;
    }
    if (attacks.some(([id]) => id === incoming.id)) {
      parried = true;
      delete bot.entities[incoming.id];
    }
    return used.length >= 2;
  }, offline);
  assert.equal(parried, true);
  assert.deepEqual(placed.slice(0, 7), Array.from({ length: 7 }, (_, y) => cell(0, y)));
  assert.deepEqual(placed.slice(7), [cell(1, 6), cell(2, 6), cell(2, 7)]);
  assert.ok(placed.every(p => bot.blockAt(p).name === 'cobblestone'));
  assert.equal(equips.slice(drawIndex).includes(sword), false);
  assert.ok(used.every(item => item === power));
  assert.equal(plan([nearGhast, shooter, pig], { elevated: true }).target.entity, nearGhast);
  assert.equal(plan([shooter, pig, ghast], { elevated: true }).target.entity, shooter);
  assert.equal(plan([ghast], { elevated: true }).action, 'approach');
  incoming.position = bot.entity.position.offset(8.1, 0, 0);
  scan([incoming]);
  assert.notEqual(combatHazard(bot)?.action, 'parry');
  incoming.position = bot.entity.position.offset(5, 0, 0);
  incoming.velocity.x = 1;
  assert.equal(combatHazard(bot), undefined);

  // A frontal approach turns into an ambush behind a solid screen.
  // Even a brute omitted by the forward visibility scan must prevent an exit.
  resetArena();
  for (const x of [-1, 0, 1]) for (const z of [-1, 0, 1]) put(x, 3, z, 'nether_bricks');
  items.push({ name: 'diamond_pickaxe', slot: 32 });
  const ambush = [mob('piglin_brute', 7, 620), mob('piglin_brute', 9, 621)];
  let atWall = false;
  await until(ambush, () => {
    if (!atWall && placed.length === 8) {
      atWall = true;
      ambush[0].position = origin.offset(0, 0, -1.77);
      ambush[1].isValid = false;
      bot.world.raycast = (from) => bot.blockAt(cell(0, 1, -1)).name === 'air' ? null :
        { position: from.z < 0 ? cell(0, 1, -3) : cell(0, 1, -1) };
    }
    return attacks.length > 0;
  }, offline, 5500);
  assert.deepEqual(dugAt, [cell(0, 1, -1)]);
  assert.deepEqual(digTools, ['diamond_pickaxe']);
  assert.deepEqual(attacks[0], [620, 'iron_sword']);
  for (const dy of [0, 2]) assert.equal(bot.blockAt(cell(0, dy, -1)).name, 'netherrack');

  // A knockback can leave the feet outside the nominal block while the
  // player's bounding box still touches it. Recover on either platform cell.
  resetArena();
  const raid = [mob('ghast', 21, 622, 6),
    ...Array.from({ length: 4 }, (_, i) => ({ ...mob('zombified_piglin', 9 + i, 630 + i), isAngry: true }))];
  let phase = 0, phaseAt, drawAt, continuousDraw = false;
  await until(raid, () => {
    const pulling = controls.has('sneak') && controls.has('forward') && !controls.has('sprint');
    if (phase === 0 && used.length === 1) {
      drawAt = Date.now();
      bot.entity.position = origin.offset(-0.35, 4, 0);
      phase++;
    } else if (phase === 1 && pulling && bot.aim.x > 10) {
      bot.entity.position = origin.offset(-0.79, 4, 0.65);
      phase++;
    } else if (phase === 2 && pulling && bot.aim.x === 0.5 && bot.aim.z === 0.5) {
      bot.entity.position = origin.offset(-0.20, 4, 0);
      phaseAt = Date.now();
      phase++;
    } else if (phase === 3 && Date.now() - phaseAt > 140 && used.length === 1 && pulling) {
      bot.entity.position = origin.offset(-0.15, 4, 0);
      phase++;
    } else if (phase === 4 && used.length === 2) {
      continuousDraw = cancelledDraws === 0 && Date.now() - drawAt >= 990;
      bot.entity.position = origin.offset(1.40, 4, 0.45);
      phase++;
    } else if (phase === 5 && pulling && bot.aim.x === 1.5 && bot.aim.z === 0.5) {
      bot.entity.position = origin.offset(1, 4, 0);
      phase++;
    }
    return phase === 6 && used.length === 3 && cancelledDraws === 0;
  }, offline, 4000);
  assert.equal(continuousDraw, true);
  assert.deepEqual(placed.at(-1), cell(1, 3));
  assert.equal(placed.length, 5);

  for (const ceiling of [true, false]) {
    resetArena();
    if (ceiling) put(0, 3, 0, 'blackstone');
    const swarm = [2, 5, 5.5, 6].map((d, i) => ({ ...mob('zombified_piglin', d, 1510 + i), isAngry: true }));
    const guard = { ...bot, game: { dimension: 'the_nether' }, heldItem: sword };
    await until(swarm, () => ceiling ? attacks.length > 1 || placed.length : placed.length === 3, offline, 2000, guard);
    assert.deepEqual(attacks[0], [1510, 'iron_sword']);
    assert.equal(placed.length, ceiling ? 0 : 3);
  }

  // Misses cannot reset the kill clock. A single remote ghast must not
  // pin a healthy archer above the mob pile when a safe drop is available.
  resetArena();
  goals.length = 0;
  function stepToFloor() {
    if (!controls.has('forward') || controls.has('sneak') || bot.entity.position.y <= 64) return;
    const dest = new Vec3(Math.floor(bot.aim.x), 64, Math.floor(bot.aim.z));
    if (combatLanding(bot, dest)) bot.entity.position = dest.offset(0.5, 0, 0.5);
  }
  const distantGhast = mob('ghast', 68, 680, 8);
  const pack = Array.from({ length: 12 }, (_, i) =>
    ({ ...mob('zombified_piglin', 6 + i / 3, 681 + i), height: 1.95, isAngry: true }));
  const clock = Date.now;
  let advance = 0;
  try {
    Date.now = () => clock() + advance;
    await until([distantGhast, ...pack], () => {
      if (used.length === 1 && !advance) advance = 11000;
      if (used.length >= 2 && advance === 11000) {
        advance = 12500;
        pack[0].position = origin.offset(1, 0, 0);
      }
      if (advance === 12500) stepToFloor();
      if (bot.entity.position.y === 64 && advance) for (const e of pack) e.isValid = false;
      return bot.entity.position.y === 64 && goals.some(Boolean);
    }, offline, 4500);
  } finally { Date.now = clock; }
  assert.deepEqual(dugAt, []);
  assert.ok(advance >= 12500);

  resetArena();
  const closePile = pack.slice(0, 3).map(e => ({ ...e, isValid: true, position: origin.offset(8, 0, 0) }));
  await until([{ ...distantGhast }, ...closePile], () => {
    if (used.length) closePile.forEach(e => { e.position = origin.offset(1, 0, 0); });
    stepToFloor();
    return used.length && bot.entity.position.y === 64;
  }, offline);
  assert.deepEqual(dugAt, [], 'walk off the four-block perch without mining');

  // Start on the extension after the last ghast dies. Return to the
  // column before walking off. Leave even unprotected supports intact.
  for (const protect of [false, true]) {
    resetArena();
    goals.length = 0;
    for (let y = 0; y < 5; y++) put(3, y, 0, 'blackstone');
    const lastGhast = mob('ghast', 18, 640, 10);
    const stragglers = Array.from({ length: 4 }, (_, i) =>
      ({ ...mob('zombified_piglin', 9 + i, 641 + i), isAngry: true }));
    let clearedAt, backOnColumn = false;
    await until([lastGhast, ...stragglers], () => {
      if (!clearedAt && used.length) {
        clearedAt = Date.now();
        lastGhast.isValid = false;
        bot.entity.position = origin.offset(1, 8, 0);
        bot.world.raycast = () => bot.blockAt(cell(3, 4));
        if (protect) bot._isProtectedBuildingBlock = (x, y, z) => x === 0 && y === 67 && z === 0;
      }
      if (clearedAt && controls.has('forward') && controls.has('sneak') && bot.aim.x === 0.5) {
        backOnColumn = true;
        bot.entity.position = origin.offset(0, 8, 0);
      }
      if (backOnColumn) stepToFloor();
      return backOnColumn && bot.entity.position.y === 64 && goals.some(Boolean);
    }, offline, 6000);
    assert.ok(backOnColumn);
    assert.deepEqual(dugAt, []);
    assert.equal(bot.blockAt(cell(1, 7)).name, 'cobblestone');
    if (protect) assert.equal(bot.blockAt(cell(0, 3)).name, 'cobblestone');
    else assert.equal(bot.heldItem, sword);
  }

  // Newly occluded archers should cost one leaf, not the whole perch.
  resetArena();
  const canopy = Array.from({ length: 7 }, (_, i) => mob(i ? 'zombie' : 'skeleton', 8 + i / 2, 650 + i));
  let screened = false;
  await until(canopy, () => {
    if (placed.length === 5 && !screened) {
      screened = true;
      put(2, 5, 0, 'dark_oak_leaves');
      bot.world.raycast = () => bot.blockAt(cell(2, 5)).name === 'air' ? null : bot.blockAt(cell(2, 5));
    }
    return screened && dugAt.length > 0 && used.length > 0;
  }, offline);
  assert.deepEqual(dugAt, [cell(2, 5)]);
  assert.deepEqual(digTools, ['iron_sword']);
  assert.equal(bot.entity.position.y, 69);

  // A distant projectile must not abort ascent. Interrupt a second ascent
  // by perching the dragon. Both routes have a safe direct landing.
  for (const interrupt of [false, true]) {
    resetArena();
    const high = mob('end_crystal', 3, 607, 14);
    for (const dy of [14, 15]) put(1, dy, 0, 'iron_bars');
    const projectile = mob('dragon_fireball', 6, 608, 4);
    projectile.velocity.x = -1;
    dragon.position = origin.offset(20, 16, 0);
    dragon.metadata[16] = 0;
    const route = cageRoute(bot, high);
    assert.equal(route.groundY, origin.y);
    await until([high, dragon], () => {
      if (placed.length >= 3) bot.entities[projectile.id] = projectile;
      if (interrupt && placed.length >= 6) dragon.metadata[16] = 6;
      if (placed.length >= 6) stepToFloor();
      return placed.length >= 6 && bot.entity.position.y === 64;
    }, offline);
    assert.equal(placed.length, interrupt ? 6 : 12);
    assert.equal(dug.filter(n => n === 'iron_bars').length, interrupt ? 0 : 2);
    assert.deepEqual(dugAt.slice(interrupt ? 0 : 2), []);
  }

  // Simulate an 18 s walk followed by repeated 7 s stretches of upward
  // progress. The approach clock must not expire during construction.
  resetArena();
  const tallCage = mob('end_crystal', 3, 660, 20);
  for (const dy of [20, 21]) put(1, dy, 0, 'iron_bars');
  bot.entity.position = origin.offset(-8, 0, 0);
  goals.length = 0;
  const realNow = Date.now;
  let elapsed = 0, lastHeight = 0;
  try {
    Date.now = () => realNow() + elapsed;
    await until([tallCage], () => {
      if (!elapsed && goals.some(Boolean)) {
        elapsed = 18000;
        bot.entity.position = origin;
      } else if (placed.length > lastHeight) {
        lastHeight = placed.length;
        elapsed += 7000;
      }
      if (dug.includes('iron_bars')) stepToFloor();
      return dug.length >= 2 && bot.entity.position.y === 64 && !controls.has('forward');
    }, offline, 4500);
  } finally { Date.now = realNow; }
  assert.ok(elapsed > 25000);
  assert.deepEqual(dug.slice(0, 2), ['iron_bars', 'iron_bars']);
  assert.equal(dugAt.length, 2);

  resetArena();
  bot.entity.position = origin.offset(0, 5, 0);
  put(0, 4, 0, 'obsidian');
  assert.equal(endDrop(bot, cell(5, 0)), undefined);
  put(1, -1, 0, 'end_stone');
  assert.deepEqual(endDrop(bot, cell(5, 0)), cell(1, 0));
  cloud.position = origin.offset(1, 0, 0);
  scan([cloud]);
  assert.equal(endDrop(bot, cell(5, 0)), undefined);
  scan([]);
  bot.entity.position = origin.offset(0, 7, 0);
  assert.equal(endDrop(bot, cell(5, 0)), undefined);
  items.push({ name: 'water_bucket', slot: 28 });
  assert.deepEqual(endDrop(bot, cell(5, 0)), cell(1, 0));
  put(1, 3, 0, 'lava');
  assert.equal(endDrop(bot, cell(5, 0)), undefined);

  resetArena();
  for (const plant of ['leaf_litter', 'short_grass', 'tall_grass', 'fern', 'large_fern', 'brown_mushroom',
    'red_mushroom', 'wildflowers', 'bush', 'dandelion', 'poppy']) {
    put(0, 0, 0, plant);
    assert.equal(combatLanding(bot, cell(0, 0)), true, plant);
  }
  for (const danger of ['fire', 'lava', 'magma_block', 'sweet_berry_bush', 'wither_rose', 'cactus']) {
    put(0, 0, 0, danger);
    assert.equal(combatLanding(bot, cell(0, 0)), false, danger);
  }
  const forest = Array.from({ length: 40 }, (_, i) =>
    mob(i < 20 ? 'zombie' : i < 30 ? 'skeleton' : 'spider', 10 + i % 8, 700 + i));
  for (const plant of ['leaf_litter', 'short_grass', 'fern']) {
    resetArena();
    put(0, 0, 0, plant);
    put(0, 2, 0, 'dark_oak_leaves');
    put(0, 3, 0, 'dark_oak_leaves');
    assert.equal(plan(forest).action, 'pillar');
    const climbers = [mob('spider', 1.1, 810, 5), mob('spider', 1.5, 811, 5)];
    let swept = false;
    // A fresh encounter per ground cover. Reusing entity objects retains the
    // interrupted encounter's building cooldown in the controller.
    await until(forest.map(e => ({ ...e })), () => {
      if (placed.length >= 5) for (const spider of climbers) bot.entities[spider.id] = spider;
      if (attacks.length) swept = controls.has('sneak') && !controls.has('sprint') && !controls.has('jump');
      return swept;
    }, offline);
    assert.deepEqual(dug, ['dark_oak_leaves', 'dark_oak_leaves']);
    assert.deepEqual(digTools, ['iron_sword', 'iron_sword']);
    assert.equal(bot.blockAt(cell(0, 0)).name, 'netherrack');
    assert.deepEqual(attacks[0], [810, 'iron_sword']);
    assert.equal(plan(forest, { elevated: true }).target.entity.name, 'skeleton');
    assert.equal(plan(forest, { elevated: true, health: 13, canEat: true }).action, 'eat');
  }
  // A stationary chase at a solid wall must build real steps. No command
  // movement or pathfinder digging is available to these actors.
  bot.pathfinder.isMoving = () => false;
  resetArena();
  items = items.filter(i => i.name !== 'bow');
  const cornerMob = mob('zombie', 8, 670);
  let pulsed = false, released = false;
  await until([cornerMob], () => {
    if (!pulsed && controls.has('jump') && controls.has('forward')) {
      pulsed = true;
      bot.entity.onGround = false;
      bot.entity.position = origin.offset(0, 0.4, 0);
    } else if (pulsed && !controls.has('jump') && controls.has('forward')) released = true;
    return released && !controls.has('jump') && Math.abs(bot.aim.z - origin.z) > 2.3;
  }, offline, 4500);
  assert.ok(pulsed && released);
  // The first manual steering pulse turns 33 degrees toward (1,1).
  // A floating roof above a pit is not a three-high wall.
  resetArena();
  items = [sword];
  for (let y = -1; y >= -5; y--) put(1, y, 1, 'air');
  put(1, 2, 1, 'stone');
  await until([cornerMob], () => controls.has('forward'), offline);
  assert.ok(bot.aim.x < 1.5, 'steer around the pit under the roof');
  for (const rise of [2, 3, 4, 5]) {
    resetArena();
    items = items.filter(i => i.name !== 'bow');
    for (let dy = 0; dy < rise; dy++) put(1, dy, 0, 'end_stone');
    const target = mob('zombie', 8, 900 + rise, rise);
    await until([target], () => placed.length === rise - 1 &&
      controls.has('jump') && controls.has('forward') && bot.aim.x === 1.5, offline, 4000);
    assert.deepEqual(placed, Array.from({ length: rise - 1 }, (_, dy) => cell(0, dy)));
    assert.equal(dugAt.length, 0);
  }
  // The last block is acknowledged before onGround. Keep the diagonal crest through landing.
  resetArena();
  items = items.filter(i => i.name !== 'bow');
  for (let y = 0; y < 3; y++) put(1, y, 1, 'stone');
  const diagonal = { ...bot, async placeBlock(base, face) {
    await bot.placeBlock.call(this, base, face);
    if (placed.length === 2) {
      this.entity.onGround = false;
      setTimeout(() => { this.entity.onGround = true; }, 570);
    }
  } };
  await until([mob('zombie', 8, 1520, 3)], () => placed.length === 2 && controls.has('forward') &&
    controls.has('jump') && diagonal.aim.x === 1.5 && diagonal.aim.z === 1.5, offline, 3000, diagonal);
  assert.equal(dugAt.length, 0);
  resetArena();
  bot.game.dimension = 'minecraft:the_end';
  bot.entity.position = origin.offset(47, 0, 0);
  const outer = mob('end_crystal', 40, 910, 19);
  bot.world.raycast = () => ({ position: cell(41, 3) });
  goals.length = 0;
  await until([outer], () => goals.some(Boolean), offline);
  const observation = goals.find(Boolean).entity.position;
  assert.ok(Math.hypot(observation.x, observation.z) <= 38);
  assert.ok(combatLanding(bot, observation));
  assert.ok(escapeLane(bot, [{ entity: outer, d: 20 }]).x < bot.entity.position.x);
  delete bot.game.dimension;

  // Re-scan while drinking. These mobs enter range *after* the first sip.
  resetArena();
  items.push(bottle());
  bot.useDuration = 550;
  const mobRush = Array.from({ length: 15 }, (_, i) => mob('zombie', 13, 920 + i));
  let movedDrinking = false, ranAfterSweep = false;
  await until(mobRush, () => {
    if (consuming) {
      mobRush.forEach((e, i) => { e.position = origin.offset(1.7 - i * 0.1, 0, 0); });
      movedDrinking ||= controls.has('forward') && bot.aim.x < origin.x;
    }
    ranAfterSweep ||= attacks.length > 0 && controls.has('sprint') && controls.has('forward');
    return attacks.length >= 2 && ranAfterSweep;
  }, offline);
  delete bot.useDuration;
  assert.equal(movedDrinking, true);
  assert.deepEqual(attacks[0], [934, 'iron_sword']);
  assert.equal(jumpsWithBlocks, 0);
  assert.equal(equips.some(it => ['netherrack', 'cobblestone'].includes(it.name)), false);

  // Four clouds in opposing directions block all regular escape lanes.
  // Even in the overlap, retain solid footing and eat while sprinting.
  resetArena();
  const clouds = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([x, z], i) => ({
    ...mob('area_effect_cloud', x, 970 + i), position: origin.offset(x, 0, z),
  }));
  dragon.position = origin.offset(21, 12, 0);
  dragon.metadata[16] = 0;
  scan([dragon, ...clouds]);
  for (let i = 0; i < 12; i++) {
    const angle = i * Math.PI / 6;
    assert.equal(safeCombatLane(bot, new Vec3(Math.cos(angle), 0, Math.sin(angle))), false);
  }
  put(-1, -1, 0, 'lava');
  put(-1, -1, -1, 'air');
  const exit = escapeLane(bot, [combatHazard(bot)]);
  assert.ok(exit && exit.distanceTo(origin) > 1.9);
  assert.ok(Math.min(...clouds.map(e => exit.distanceTo(e.position))) > 1.45);
  assert.equal(bot.blockAt(exit.floored().offset(0, -1, 0)).name, 'stone');
  items.push(apple);
  bot.health = 13;
  bot.useDuration = 1600;
  let escapingWithApple = false;
  await until([dragon, ...clouds], () => {
    escapingWithApple ||= consuming && bot.heldItem === apple && controls.has('forward') && controls.has('sprint');
    return used.includes(apple) && !consuming;
  }, offline);
  delete bot.useDuration;
  assert.ok(escapingWithApple);
  assert.deepEqual(used, [apple]);

  // A blocked crystal needs a new observation point even if its projected
  // ground goal is already within pathfinder tolerance.
  resetArena();
  goals.length = 0;
  bot.game.dimension = 'minecraft:the_end';
  bot.entity.position = origin.offset(17, 0, 0);
  const screenedCrystal = mob('end_crystal', 17, 980, 24);
  bot.world.raycast = () => bot.blockAt(cell(17, -1));
  let orbitGoal;
  await until([dragon, screenedCrystal], () => {
    orbitGoal ??= goals.find(Boolean)?.entity.position;
    if (orbitGoal && controls.has('forward')) bot.world.raycast = () => null;
    return used.includes(power);
  }, offline);
  assert.ok(Math.hypot(orbitGoal.x, orbitGoal.z) >= 15 && Math.hypot(orbitGoal.x, orbitGoal.z) <= 35);
  assert.ok(orbitGoal.distanceTo(bot.entity.position) > 5);
  delete bot.game.dimension;

  resetArena();
  // A shallow downhill lane ends next to a lava cliff. Its centre alone
  // looks walkable, but a strafe must choose the opposite side.
  const netherBot = { ...bot, game: { dimension: 'the_nether' } };
  for (let x = 1; x <= 4; x++) put(x, -1, 0, 'air');
  for (let dy = -1; dy >= -10; dy--) put(2, dy, 1, dy === -10 ? 'lava' : 'air');
  assert.equal(safeCombatLane(netherBot, new Vec3(1, 0, 0)), false);
  const sentry = mob('blaze', 0, 1060);
  sentry.position = origin.offset(0, 0, 12);
  await until([sentry], () => used.includes(power) && controls.has('right'), offline, 2500, netherBot);
  assert.equal(placed.length, 0);
  const distantRaid = [mob('ghast', 40, 1061, 6), ...Array.from({ length: 5 }, (_, i) =>
    ({ ...mob('zombified_piglin', 25 + i / 2, 1062 + i), isAngry: true }))];
  used.length = 0;
  await until(distantRaid, () => placed.length >= 4, { ...offline, maxRange: 16 }, 2500, netherBot);
  assert.ok(placed.slice(0, 4).every((p, i) => p.equals(cell(0, i))));
  assert.ok(placed.slice(0, 4).every(p => bot.blockAt(p).name === 'cobblestone'));

  // Strength first, then the pillar and the outer blast shield before any
  // secondary buff, strafe or arrow. Two directions leave an open firing lane.
  resetArena();
  const volley = [mob('ghast', 28, 1270, 7), mob('ghast', 34, 1271, 8), mob('ghast', -22, 1272, 7)];
  items.push(bottle(), bottle(12, 13));
  const startRaid = Date.now();
  let firstPlacement;
  const builder = { ...netherBot, heldItem: null, async placeBlock(base, face) {
    firstPlacement ??= Date.now();
    await bot.placeBlock.call(this, base, face);
  } };
  await until(volley, () => placed.length === 8, offline, 3000, builder);
  assert.ok(firstPlacement - startRaid <= 2000);
  assert.deepEqual(used.map(combatPotion), ['strong_strength']);
  assert.deepEqual(placed.slice(4), [cell(1, 3), cell(2, 3), cell(2, 4), cell(2, 5)]);
  assert.ok(placed.every(p => bot.blockAt(p).name === 'cobblestone'));
  assert.equal(plan(volley, { elevated: true, health: 15, canEat: true }).action, 'eat');
  const large = mob('large_fireball', 5, 1273, 5);
  large.velocity.x = -1;
  const small = mob('small_fireball', 3, 1274, 5);
  small.velocity.x = -1;
  assert.equal(plan([...volley, small, large], { elevated: true, health: 15, canEat: true }).target.entity, large);

  // In the one-block case, only a diagonal landing is available, one block
  // below the original ground, with grass and a hostile in the landing cell.
  let stepped = 0;
  for (const height of [1, 2, 3]) {
    resetArena();
    goals.length = 0;
    const lowWave = [mob('ghast', 25, 1070), ...Array.from({ length: 4 }, (_, i) => mob('zombie', 9 + i, 1071 + i))];
    const lowBot = { ...bot, digTime: () => 8000, async placeBlock(base, face) {
      if (face.y && placed.length >= height) {
        this.entity.position = origin.offset(0, height, 0);
        this.entity.onGround = true;
        throw new Error('next block unavailable');
      }
      await bot.placeBlock.call(this, base, face);
    } };
    items = items.filter(i => !i.name.endsWith('_pickaxe'));
    let leftAt, landedAt;
    await until(lowWave, () => {
      if (used.length && lowWave[0].isValid !== false) {
        lowWave[0].isValid = false;
        lowBot.world.raycast = () => ({ name: 'dark_oak_log', position: cell(3, 1) });
        if (height === 1) {
          for (const x of [-1, 0, 1]) for (const z of [-1, 0, 1]) {
            if (x || z) put(x, -1, z, 'lava');
          }
          put(-1, -1, 1, 'short_grass');
          lowWave[1].position = origin.offset(-1, -1, 1);
        }
        leftAt = Date.now();
      }
      if (leftAt && !landedAt && controls.has('forward') && !controls.has('sneak')) {
        const p = new Vec3(Math.floor(lowBot.aim.x), height === 1 ? 63 : 64, Math.floor(lowBot.aim.z));
        if (combatLanding(lowBot, p)) {
          lowBot.entity.position = p.offset(0.5, 0, 0.5);
          landedAt = Date.now();
        }
      }
      return landedAt && goals.some(Boolean);
    }, offline, 3500, lowBot);
    assert.equal(dug.length, 0);
    assert.ok(landedAt - leftAt < 300);
    assert.equal(lowBot.entity.position.y, height === 1 ? 63 : 64);
    stepped++;
  }

  resetArena();
  // No pick or bucket. Step straight down eight blocks away from lava.
  const dropWave = () => [mob('ghast', 19, 1080, 10),
    ...Array.from({ length: 4 }, (_, i) => mob('zombie', 8 + i, 1081 + i))];
  const dropEnemies = dropWave();
  for (let dy = 0; dy < 5; dy++) put(3, dy, 0, 'blackstone');
  put(-1, -1, 0, 'lava');
  items = items.filter(it => !it.name.endsWith('_pickaxe'));
  const steps = [];
  const walker = { ...bot, digTime: () => 7500 };
  await until(dropEnemies, () => {
    if (used.length) {
      dropEnemies[0].isValid = false;
      for (const enemy of dropEnemies.slice(1)) enemy.position = origin.offset(2, 0, 0);
    }
    if (used.length && controls.has('forward') && !controls.has('sneak') && walker.entity.position.y > 64) {
      const start = walker.entity.position.floored();
      const dest = walker.aim.floored();
      for (let dy = 1; dy <= 20; dy++) {
        const next = new Vec3(dest.x, start.y - dy, dest.z);
        if (!combatLanding(walker, next)) continue;
        steps.push(dy);
        walker.entity.position = next.offset(0.5, 0, 0.5);
        break;
      }
    }
    return steps.length > 0 && walker.entity.position.y <= 67;
  }, offline, 4000, walker);
  assert.deepEqual(steps, [8]);
  assert.ok(placed.every(p => p.x !== -1));
  assert.equal(dug.length, 0);

  resetArena();
  // With no safe landing, mine only our own support and retain the tool lock.
  const lockEnemies = dropWave();
  for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) {
    if (x || z) put(x, -1, z, 'lava');
  }
  let locked = false;
  const digger = { ...bot, async dig(b) {
    const before = this.heldItem;
    await equipBestWeapon(this);
    await new Promise(resolve => setTimeout(resolve, 100));
    locked = this.heldItem === before && before.name === 'iron_pickaxe';
    return bot.dig.call(this, b);
  } };
  await until(lockEnemies, () => {
    if (used.length) {
      lockEnemies[0].isValid = false;
      for (const enemy of lockEnemies.slice(1)) enemy.position = origin.offset(2, 0, 0);
    }
    return dug.length > 0;
  }, offline, 3000, digger);
  assert.equal(locked, true);
  resetArena();
  const baseRaid = dropWave();
  const baseGuard = { ...bot, game: { dimension: 'the_nether' }, heldItem: sword };
  const pair = baseRaid.slice(1, 3);
  items.push({ name: 'water_bucket', slot: 29 });
  await until(baseRaid, () => {
    if (used.length && baseRaid[0].isValid !== false) {
      for (const e of baseRaid) e.isValid = pair.includes(e);
      for (const [i, e] of pair.entries()) e.position = origin.offset(i ? 1.5 : -1.5, 0, 0);
      baseGuard.health = 12;
    }
    if (used.length && controls.has('forward') && !controls.has('sneak')) {
      assert.notEqual(baseGuard.heldItem?.name, 'water_bucket');
      assert.equal(baseGuard.entity.position.y, 68);
      baseGuard.entity.position = new Vec3(baseGuard.aim.x, 64, baseGuard.aim.z);
    }
    return used.length && bot.entity.position.y === 64;
  }, offline, 5000, baseGuard);
  assert.equal(dug.length, 0);
  resetArena();
  const meal = { name: 'rabbit_stew', slot: 30 };
  const custom = { name: 'festival_dish', custom_data: { 'geminicat:mill_food': 'tripes' }, slot: 31 };
  const poison = { name: 'pufferfish' };
  bot.food = 11;
  assert.equal(combatFood(bot, [poison, { name: 'beetroot' }, meal, apple]), meal);
  assert.equal(combatFood(bot, [poison, custom]), custom);
  assert.equal(combatFood(bot, [poison]), undefined);
  assert.equal(combatFood(bot, [{ name: 'salmon_bucket' }]), undefined);
  assert.equal(combatFood({ ...bot, registry: null, mcData: registry }, [meal]), meal);
  assert.equal(combatFood({ ...bot, food: 2 }, [poison]), undefined, 'do not poison a starving fighter');
  const ration = { name: 'ration', componentMap: new Map([['food', { data: { nutrition: 10, saturation: 18 } }]]) };
  assert.equal(combatFood(bot, [meal, ration]), ration);
  items.push(custom);
  await until([mob('zombie', 10, 1100)], () => used.includes(custom) && !consuming, offline);

  resetArena();
  const gold = { name: 'golden_apple', slot: 23 };
  const splash = { ...bottle(25), name: 'splash_potion' };
  bot.health = 12;
  items.push(gold, apple);
  await until([mob('ravager', 10, 1101)], () => used.includes(gold) && !consuming, offline);
  assert.ok(items.includes(apple));
  items.push(splash);
  await until([mob('zombie', 10, 1102)], () => used.includes(splash) && !consuming, offline);
  assert.ok(used.includes(splash) && !items.includes(splash));
  for (const [id, hp] of [[33, 14], [21, 9], [15, 20]]) {
    bot.health = hp;
    items = [bottle(id)];
    assert.equal(combatConsumable(bot, scan([brute]), {}), items[0]);
  }
  const gearSlots = [];
  const armor = { name: 'diamond_chestplate', enchants: [{ name: 'protection', lvl: 4 }] };
  const shield = { name: 'shield' }, totem = { name: 'totem_of_undying' };
  const outfit = [shield, { name: 'diamond_chestplate' }, armor];
  const armorer = { ...bot, inventory: { items: () => outfit, slots: gearSlots },
    async equip(it, slot) { gearSlots[slot === 'torso' ? 6 : 45] = it; } };
  await equipNormanArmor(armorer, undefined, true);
  assert.equal(gearSlots[6], armor);
  assert.equal(gearSlots[45], shield);
  outfit.push(totem);
  await equipNormanArmor(armorer, undefined, true);
  assert.equal(gearSlots[45], totem);
  const cross = { name: 'crossbow', enchants: [{ name: 'quick_charge', lvl: 3 }, { name: 'multishot', lvl: 1 }] };
  assert.equal(selectBestBow([kit[1], cross], registry, true), cross);
  assert.equal(selectBestBow([cross, power], registry, true), power);
  resetArena();
  const loaded = { ...cross, componentMap: new Map([['charged_projectiles', { data: [{ name: 'arrow' }] }]]) };
  items = [sword, loaded];
  let fired = false;
  const marksman = { ...bot, activateItem() { fired = this.heldItem === loaded; } };
  await until([mob('blaze', 12, 1103)], () => fired, offline, 2000, marksman);
  assert.equal(fired, true);
  for (const name of ['mace', 'trident', 'iron_axe', 'iron_sword']) {
    const weapon = { name, enchants: [{ name: 'smite', lvl: 5 }] };
    assert.ok(scoreMeleeWeapon(weapon, registry) > scoreMeleeWeapon({ name }, registry));
  }

  resetArena();
  commands.length = 0;
  items.push({ name: 'dirt', count: 32, slot: 28 });
  const warden = mob('warden', 9, 1110);
  const mixedRaid = [warden, mob('ravager', 7, 1111), ...Array.from({ length: 6 },
    (_, i) => mob(i < 3 ? 'evoker' : 'skeleton', 11 + i, 1112 + i))];
  assert.equal(plan(mixedRaid, { pillarHeight: 12 }).action, 'kite');
  assert.equal(plan(mixedRaid, { pillarHeight: 21 }).action, 'pillar');
  const sniper = { ...bot };
  const vex = mob('vex', 1, 1120, 22);
  let aimedDown = false;
  await until(mixedRaid, () => {
    if (used.includes(power) && !aimedDown) {
      assert.equal(sniper.entity.position.y, origin.y + 22);
      assert.ok(controls.has('sneak'));
      assert.ok(sniper.aim.y < origin.y + 5);
      assert.equal(sniper.aim.x, mixedRaid[2].position.x);
      assert.equal(nearbyThreats(sniper, 16).length, mixedRaid.length);
      aimedDown = true;
      bot.entities[vex.id] = vex;
    }
    return attacks.some(([id]) => id === vex.id);
  }, {}, 5000, sniper);
  assert.deepEqual(commands, [potionCommand + 3, appleCommand]);
  assert.equal(combatPotion(used[0]), 'strong_strength');
  assert.equal(used[1], apple);
  assert.equal(aimedDown, true);
  assert.equal(dug.length, 0);
  assert.deepEqual(attacks[0], [vex.id, 'iron_sword']);
  supplyCombatItems(sniper, {}, true);
  assert.equal(commands.length, 2);
  items = [];
  sniper.entity.effects = {};
  try {
    Date.now = () => clock() + 91000;
    supplyCombatItems(sniper, {}, false);
    assert.equal(commands[2], potionCommand + 1);
  } finally { Date.now = clock; }

  resetArena();
  // A screened evoker enters the scan from the high platform. Preserve it
  // through the bucket drop and resume the ground chase without another give.
  const lastCaster = mob('evoker', 29, 1161);
  const guardian = mob('warden', 10, 1160);
  const water = { name: 'water_bucket', slot: 29 };
  const empty = { name: 'bucket', slot: 29 };
  items.push(water, { name: 'cobblestone', count: 32, slot: 30 });
  goals.length = 0;
  let poured = false, retrieved = false, dropped = false, fallingAt;
  const diver = { ...bot, game: { dimension: 'overworld' },
    blockAt(p) { return { ...bot.blockAt(p), metadata: 0 }; },
    activateItem() {
    if (this.heldItem === water) {
      assert.equal(this.entity.position.y, 66.5, 'wait until the landing is within bucket reach');
      poured = true;
      items.splice(items.indexOf(water), 1, empty);
      this.heldItem = empty;
      this.entity.position = new Vec3(this.entity.position.x, 64, this.entity.position.z);
      this.entity.onGround = true;
      terrain.set(this.entity.position.floored().toString(), 'water');
    } else if (this.heldItem === empty) {
      retrieved = true;
      terrain.delete(this.entity.position.floored().toString());
      items.splice(items.indexOf(empty), 1, water);
      this.heldItem = water;
    } else bot.activateItem.call(this);
  } };
  await until([guardian, lastCaster], () => {
    if (used.includes(power) && guardian.isValid !== false) {
      guardian.isValid = false;
      diver.world.raycast = () => ({ name: 'stone', position: cell(8, 3) });
    }
    if (diver.heldItem === water && controls.has('forward') && !controls.has('sneak') && !dropped) {
      dropped = true;
      fallingAt = Date.now();
      diver.entity.position = new Vec3(diver.aim.x, 66.89, diver.aim.z);
      diver.entity.onGround = false;
    }
    if (dropped && diver.entity.position.y === 66.89 && Date.now() - fallingAt >= 80) {
      // Paper 生存模式下，脚离地 2.89 格时点桶可能没有放出水。
      diver.entity.position = new Vec3(diver.aim.x, 66.5, diver.aim.z);
    }
    return retrieved && goals.some(g => g?.entity === lastCaster);
  }, offline, 4500, diver);
  assert.ok(poured && retrieved && dropped);
  const pond = { ...bot, heldItem: empty, game: { dimension: 'overworld' },
    blockAt(p) { return { ...bot.blockAt(p), metadata: 0 }; },
    activateItem() { assert.fail('must never scoop an unrelated natural source'); } };
  bot.entity.position = origin;
  put(1, 0, 0, 'water');
  items.push(empty);
  pond.entities = { 1411: mob('zombie', 2, 1411) };
  await defendNearbyHostiles(pond, { ...offline, timeoutMs: 120 });
  items.splice(items.indexOf(empty), 1);
  assert.equal(bot.blockAt(cell(1, 0)).name, 'water');
  terrain.delete(cell(1, 0).toString());
  assert.equal(dug.length, 0);
  assert.equal(nearbyThreats(diver, 16)[0].entity, lastCaster);
  lastCaster.position = origin.offset(45, 0, 0);
  assert.equal(nearbyThreats(diver, 16)[0].entity, lastCaster);
  const behindSlope = ['skeleton', 'zombie', 'spider', 'piglin', 'ravager', 'evoker', 'vex'].map((name, i) =>
    ({ ...mob(name, 39.3 + i, 1250 + i), isAngry: true }));
  diver.entities = Object.fromEntries(behindSlope.map(e => [e.id, e]));
  diver.world.raycast = from => ({ name: 'dirt', position: cell(from.x > 20 ? 12 : 11, 1) });
  const pursuit = nearbyThreats(diver, 16);
  assert.equal(pursuit.length, behindSlope.length);
  assert.ok(pursuit.every(t => t.blocked && !t.reachable));
  diver.world.raycast = from => ({ name: 'deepslate', position: cell(from.x > 20 ? 24 : 4, 1) });
  assert.equal(nearbyThreats(diver, 16).length, 0, 'do not pursue through solid cave walls');
  resetArena();
  // Even with an iron pick available, leave the scaffold intact. Include
  // the four-block threshold, a taller End cage, and an unsafe lava edge.
  for (const height of [4, 12, 20, 0]) {
    resetArena();
    items.push(water);
    poured = retrieved = dropped = false;
    const jumper = { ...diver, game: { dimension: height ? 'the_end' : 'overworld' } };
    const ghast = mob('ghast', 18, 1271, 10);
    const enemies = Array.from({ length: 4 }, (_, i) => mob('zombie', 8 + i, 1272 + i));
    if (height) for (const y of [height + 2, height + 3]) put(1, y, 0, 'iron_bars');
    put(-1, -1, 0, 'lava');
    const targets = height ? [mob('end_crystal', 3, 1270, height + 2)] : [ghast, ...enemies];
    await until(targets, () => {
      if (!height && used.length) {
        ghast.isValid = false;
        for (const e of enemies) e.position = origin.offset(2, 0, 0);
      }
      if (jumper.heldItem === water && controls.has('forward') && !dropped) {
        dropped = true;
        jumper.entity.position = new Vec3(jumper.aim.x, 66.5, jumper.aim.z);
        jumper.entity.onGround = false;
      }
      return retrieved;
    }, offline, 3500, jumper);
    assert.ok(poured && dropped && retrieved);
    assert.equal(jumper.entity.position.y, 64);
    assert.equal(bot.blockAt(cell(-1, -1)).name, 'lava');
    assert.deepEqual(dug, height ? ['iron_bars', 'iron_bars'] : []);
    assert.equal(placed.filter(p => !p.x && !p.z).length, height || 4);
  }
  // No bucket, 20-block End cage. The only valid floor is on the south side.
  for (const hp of [20, 12]) {
    resetArena();
    const climber = { ...bot, game: { dimension: 'the_end' }, health: hp };
    for (const y of [22, 23]) put(1, y, 0, 'iron_bars');
    for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) {
      if (x === 0 && z >= 0) continue;
      if (z === -1) for (let y = -1; y >= -24; y--) put(x, y, z, 'air');
      else put(x, -1, z, x < 0 ? 'lava' : 'fire');
    }
    await until([mob('end_crystal', 3, 1470, 22)], () => {
      if (dug.length >= 2 && controls.has('forward') && !controls.has('sneak')) {
        assert.equal(hp, 20, 'low health must not risk a lethal fall');
        assert.equal(climber.entity.position.y, 84);
        assert.equal(Math.floor(climber.aim.x), 0);
        assert.equal(Math.floor(climber.aim.z), 1);
        climber.entity.position = origin.offset(0, 0, 1);
      }
      return hp === 20 ? dug.length >= 2 && climber.entity.position.y === 64 : dug.includes('cobblestone');
    }, offline, 4500, climber);
    if (hp === 20) assert.deepEqual(dug, ['iron_bars', 'iron_bars']);
  }
  resetArena();
  const forestBot = { ...bot };
  const sentries = Array.from({ length: 7 }, (_, i) => mob('skeleton', 9 + i, 1130 + i));
  const straggler = mob('skeleton', 49.14, 1140);
  goals.length = 0;
  await until(sentries, () => used.includes(power), offline, 3000, forestBot);
  assert.equal(placed.length, 0);
  assert.equal(goals.some(Boolean), false);
  forestBot.entities = { 1140: straggler, 1141: mob('zombie', 56.1, 1141) };
  forestBot.world.raycast = from => ({ name: 'dark_oak_log', position: cell(from.x < 10 ? 4 : 36, 1) });
  const tracked = nearbyThreats(forestBot, 16);
  assert.equal(tracked.length, 1);
  assert.ok(tracked[0].blocked && !tracked[0].reachable);
  assert.equal(isEntityReachableForCombat(forestBot, straggler, 16), true);
  assert.equal(decideTactics(tracked, { health: 20, canShoot: true }).action, 'flank');
  goals.length = 0;
  let trunkTime = 0;
  try {
    Date.now = () => clock() + trunkTime;
    put(0, -1, 5, 'lava');
    const replacement = mob('skeleton', -10, 1142);
    let turned = false;
    await until([straggler], () => {
      if (goals.some(g => g?.entity === straggler) && trunkTime < 2300) trunkTime += 100;
      if (!turned && trunkTime >= 2200 && ['forward','jump','sprint'].every(k => controls.has(k)) &&
          Math.abs(forestBot.aim.x - origin.x) < 0.1) {
        assert.equal(forestBot.aim.z - origin.z, 3, 'stop before the lava margin');
        turned = true;
        delete forestBot.entities[straggler.id];
        forestBot.entities[replacement.id] = replacement;
      }
      return turned && goals.some(g => g?.entity === replacement);
    }, offline, 3000, forestBot);
  } finally { Date.now = clock; }
  assert.equal(attacks.length, 0);
  assert.equal(dug.length, 0);

  resetArena();
  // After the melee wave dies, step off a low pillar and cut the leaf
  // screening the last archer, take the shot, then close with the sword.
  resetArena();
  goals.length = 0;
  const bowman = mob('skeleton', 9, 1320);
  const guards = Array.from({ length: 6 }, (_, i) => mob('zombie', 5, 1321 + i));
  const ranger = { ...bot };
  let walkingSince;
  await until([bowman, ...guards], () => {
    if (placed.length >= 3 && guards[0].isValid !== false) {
      for (const e of guards) e.isValid = false;
      put(2, 1, 0, 'dark_oak_leaves');
      ranger.world.raycast = () => terrain.has(cell(2, 1).toString()) ? bot.blockAt(cell(2, 1)) : null;
    }
    if (placed.length && controls.has('forward') && !controls.has('sneak') && ranger.entity.position.y === 67) {
      // 减速时已向边缘移动，但 600ms 还没离台。应保持方向，不能回中重试。
      walkingSince ??= Date.now();
      const elapsed = Date.now() - walkingSince;
      const progress = Math.min(elapsed / 1800, 0.45);
      ranger.entity.position = elapsed < 800
        ? origin.offset((ranger.aim.x - origin.x) * progress, 3, (ranger.aim.z - origin.z) * progress)
        : new Vec3(ranger.aim.x, 64, ranger.aim.z);
    } else if (walkingSince && ranger.entity.position.y === 67) {
      assert.fail('stopped despite progress toward the landing');
    }
    if (used.length >= 2) bowman.position = origin.offset(2, 0, 0);
    return attacks.some(([id, weapon]) => id === bowman.id && weapon === 'iron_sword');
  }, offline, 3900, ranger);
  assert.equal(placed.length, 3);
  assert.equal(ranger.entity.position.y, 64);
  assert.deepEqual(dug, ['dark_oak_leaves']);
  assert.deepEqual(used.slice(0, 2), [power, power]);
  resetArena();
  await until([mob('spider', 7, 1403)], () => used.length >= 2, offline);
  assert.deepEqual(used, [power, power]);

  // A jumping piglin two blocks below the archer must not interrupt the draw.
  resetArena();
  const jumperPig = { ...mob('zombified_piglin', 8, 1410), height: 1.95, isAngry: true };
  const raidSniper = { ...netherBot, heldItem: sword };
  await until([mob('ghast', 22, 1411, 8), mob('ghast', 30, 1412, 9), jumperPig], () => {
    if (raidSniper.entity.position.y >= 68) jumperPig.position = raidSniper.entity.position.offset(1, -2, 0);
    assert.equal(cancelledDraws, 0, 'uninterrupted until the test aborts the second draw');
    return used.length >= 2;
  }, offline, 4000, raidSniper);
  assert.ok(raidSniper.entity.position.y >= 68 && raidSniper.aim.x > 15);
  assert.equal(attacks.length, 0);

  // Trigger a timed descent while one wounded-bot threat remains on a lower ledge.
  resetArena();
  const ledgeRaid = Array.from({ length: 13 }, (_, i) => mob('zombie', 9, 1420 + i));
  const ledgeSentry = { ...netherBot, heldItem: sword };
  let ledgeTime = 0;
  let drawsBeforeBlockedStep = null;
  try {
    Date.now = () => clock() + ledgeTime;
    await until(ledgeRaid, () => {
      if (placed.length === 3 && !ledgeTime) {
        ledgeSentry.health = 15;
        ledgeRaid[0].position = origin.offset(5.5, -3, 0);
        for (const e of ledgeRaid.slice(1)) e.isValid = false;
        ledgeTime = 13000;
      } else if (ledgeTime === 13000 && used.length) {
        // 单次推进到第二次下台判定，之后保留真实的迈步和拉弓时长。
        ledgeTime = 27000;
      }
      if (ledgeTime && controls.has('forward') && !controls.has('sneak')) {
        // 与下方可正常走下高台的用例相反，这里模拟被阻挡，坐标始终不变。
        drawsBeforeBlockedStep ??= used.length;
      }
      return drawsBeforeBlockedStep !== null && used.length > drawsBeforeBlockedStep &&
        used.length >= 2 && ledgeTime > 26000;
    }, offline, 3500, ledgeSentry);
  } finally { Date.now = clock; }
  assert.equal(ledgeSentry.entity.position.y, 67);
  assert.equal(dug.length, 0);

  // Two screened ghasts cannot pin the bot above a crossbow piglin.
  resetArena();
  goals.length = 0;
  const screenedRaid = [mob('ghast', 25, 1310, 6), mob('ghast', -30, 1311, 7)];
  const gunner = { ...mob('piglin', 8, 1312), isAngry: true, equipment: [{ name: 'crossbow' }] };
  const raider = { ...netherBot, heldItem: sword };
  let raidTime = 0;
  try {
    Date.now = () => clock() + raidTime;
    await until([...screenedRaid, gunner], () => {
      if (placed.length >= 8 && !raidTime) {
        raider.world.raycast = (from, dir) => dir.y > 0 ? { name: 'blackstone', position: cell(9, 6) } : null;
        raidTime = 10100;
      }
      if (raidTime && controls.has('forward') && !controls.has('sneak')) {
        raider.entity.position = new Vec3(raider.aim.x, 64, raider.aim.z);
      }
      return raider.entity.position.y === 64 && goals.some(g => g?.entity === gunner) && controls.has('sprint');
    }, offline, 3200, raider);
  } finally { Date.now = clock; }
  assert.deepEqual(dug, []);
  assert.equal(placed.length, 8);

  resetArena();
  // Intermediate steps inside breath may only increase clearance.
  const cloudCenter = mob('area_effect_cloud', -1, 1313);
  scan([cloudCenter]);
  for (const dy of [0, 1, -1, -2]) {
    terrain.clear();
    for (let y = -1; y >= dy; y--) put(1, y, 0, 'air');
    put(1, dy - 1, 0, 'end_stone');
    assert.ok(combatLanding(bot, cell(1, dy), cell(0, 0)));
    assert.ok(!combatLanding(bot, cell(1, dy)));
    assert.ok(!combatLanding(bot, cell(0, 0), cell(1, dy)));
  }
  assert.ok(!combatLanding(bot, cell(-1, 0), cell(0, 0)));

  // Floor coordinates can be inside the support on fractional terrain.
  for (const [surface, y, firstY] of [['soul_sand', 40.875, 41], ['mud', 64.875, 65], ['stone', 65.25, 65]]) {
    resetArena();
    const builder = { ...bot, game: { dimension: 'the_nether' },
      entity: { ...bot.entity, position: new Vec3(0.5, y, 0.5) },
      blockAt(p) {
        const position = p.floored();
        const name = terrain.get(position.toString()) ?? (position.y < firstY ? surface : 'air');
        return { name, position, boundingBox: registry.blocksByName[name].boundingBox };
      } };
    await until([mob('ghast', 18, 1201, y - 60), mob('ghast', 24, 1202, y - 60)],
      () => placed.length >= 3, offline, 1800, builder);
    assert.deepEqual(placed.slice(0, 3), [0, 1, 2].map(i => new Vec3(0, firstY + i, 0)));
    assert.equal(terrain.get(placed[0].toString()), 'cobblestone');
  }

  // The only open corridor goes downhill. A third block of drop or lava
  // must not be accepted just because the first two cells are clear.
  for (const drop of [1, 2, 3]) {
    resetArena();
    for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) {
      if (!x && !z) continue;
      if (x > 0 && z === 0) {
        for (let dy = 1; dy <= drop; dy++) put(x, -dy, 0, 'air');
      } else {
        put(x, 0, z, 'obsidian');
        put(x, 1, z, 'obsidian');
      }
    }
    scan([mob('area_effect_cloud', -1, 1203)]);
    const lane = escapeLane(bot, [combatHazard(bot)]);
    if (drop < 3) assert.ok(lane && lane.x > origin.x + 2);
    else assert.equal(lane, null);
    put(1, -drop - 1, 0, 'lava');
    assert.equal(escapeLane(bot, [combatHazard(bot)]), null);
  }

  // A two-high pit offers no horizontal exit. Escape vertically or
  // route to supported End stone if the inventory has no scaffold.
  for (const blocks of [true, false]) {
    resetArena();
    goals.length = 0;
    if (!blocks) items = [sword];
    for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) {
      if (x || z) for (const dy of [0, 1]) put(x, dy, z, 'end_stone');
    }
    put(10, -1, 0, 'end_stone');
    const trappedEnd = { ...bot, game: { dimension: 'the_end' }, heldItem: sword };
    await until([mob('area_effect_cloud', 0, 1231), mob('ender_dragon', 25, 1232, 16)],
      () => {
        if (blocks) return placed.length >= 2;
        if (!goals.some(Boolean)) return false;
        // The planner accepts the goal but never moves. Open a step and
        // require the controller to cancel the stale goal and sprint up.
        for (let x = 1; x <= 4; x++) put(x, 0, 0, 'end_stone');
        put(1, 1, 0, 'air');
        return goals.at(-1) === null && controls.has('jump') && controls.has('forward') && controls.has('sprint');
      }, offline, 3400, trappedEnd);
    if (blocks) {
      assert.deepEqual(placed, [cell(0, 0), cell(0, 1)]);
      assert.equal(combatHazard(trappedEnd), undefined);
      assert.equal(dug.length, 0);
    } else assert.ok(goals.find(Boolean).entity.position.equals(cell(10, 0)));
  }

  for (const distant of [false, true]) {
    resetArena();
    const groundRaid = Array.from({ length: 13 }, (_, i) =>
      ({ ...mob('zombified_piglin', 9, 1240 + i), isAngry: true, height: 1.95 }));
    if (distant) groundRaid.push(mob('ghast', 85, 1260, 8));
    const sweeper = { ...bot, game: { dimension: 'the_nether' } };
    await until(groundRaid, () => {
      if (placed.length >= 3) for (const e of groundRaid.slice(0, 3)) e.position = origin.offset(1, 0, 0);
      return attacks.length >= 2;
    }, offline, 3000, sweeper);
    assert.equal(placed.length, 3);
    assert.equal(sweeper.entity.position.y, 67);
    assert.equal(dug.length, 0);
  }

  // A sword hit must not clear movement while breaking a surround. The
  // opening behind us rises one block, with zombies on both flanks.
  resetArena();
  const surround = [[1, 0], [1, 1], [1, -1], [0, 1], [0, -1], [2, 0]].map(([x, z], i) =>
    ({ ...mob('zombie', x, 1210 + i), position: origin.offset(x, 0, z) }));
  for (let x = -4; x < 0; x++) for (let z = -3; z <= 3; z++) put(x, 0, z, 'dirt');
  let runningAt, stopped = false, gapOpened = false;
  const fighter = { ...bot, heldItem: sword, clearControlStates() {
    if (runningAt) stopped = true;
    controls.clear();
  } };
  await until(surround, () => {
    const moving = ['forward', 'sprint', 'jump'].every(key => controls.has(key));
    if (moving && !gapOpened) runningAt ??= Date.now();
    if (runningAt && Date.now() - runningAt < 850 && (!moving || fighter.aim.x >= origin.x)) stopped = true;
    if (runningAt && Date.now() - runningAt >= 850 && attacks.length) {
      runningAt = null;
      gapOpened = true;
      for (const e of surround) e.position = origin.offset(2.8, 0, 0);
    }
    return placed.length >= 3;
  }, offline, 2000, fighter);
  assert.ok(!stopped);
  assert.equal(attacks[0][1], 'iron_sword');
  assert.equal(jumpsWithBlocks, 3);
  assert.equal(terrain.get(cell(0, 0).toString()), 'cobblestone');
  for (const gold of [apple, { name: 'golden_apple', slot: 12 }]) {
    resetArena();
    items.push(gold);
    const wounded = { ...bot, health: 12, food: 20 };
    await until(surround, () => used.includes(gold) && !consuming, offline, 3000, wounded);
    assert.equal(used[0], gold);
  }

  // A one-block End-stone ledge straight away from the breath must not
  // cancel sprint/jump every physics tick. A two-block face requires a turn.
  for (const rise of [1, 2]) {
    resetArena();
    for (let x = 1; x <= 4; x++) for (let y = 0; y < rise; y++) put(x, y, 0, 'end_stone');
    const fumes = mob('area_effect_cloud', -1, 1198);
    const runner = { ...bot, game: { dimension: 'the_end' }, clearControlStates() {
      if (this.started) this.interrupted = true;
      controls.clear();
    } };
    let heldJump = false, turned = false;
    await until([fumes, mob('ender_dragon', 20, 1199, 16)], () => {
      if (controls.has('forward') && controls.has('sprint')) {
        runner.started ??= Date.now();
        if (rise === 1) {
          const elapsed = Date.now() - runner.started;
          if (elapsed >= 120) {
            runner.entity.onGround = false;
            runner.entity.position = origin.offset(0.25, 0.7, 0);
          }
          if (elapsed < 480 && !controls.has('jump')) runner.interrupted = true;
          heldJump ||= controls.has('jump') && elapsed >= 480;
        } else turned ||= Math.abs(runner.aim.z - origin.z) > 0.5;
      }
      if (heldJump || turned) {
        assert.ok(!runner.interrupted);
        delete runner.started;
        delete bot.entities[fumes.id];
        return true;
      }
      return false;
    }, offline, 1500, runner);
    assert.ok(rise === 1 ? heldJump : turned);
  }
  resetArena();
  // Keep sprinting through a delayed position update, then close to sword range.
  const resting = mob('ender_dragon', 0, 1314, 1);
  resting.metadata[16] = 6;
  const uphillRunner = { ...bot, heldItem: sword, game: { dimension: 'the_end' } };
  bot.entity.position = origin.offset(36, 0, 0);
  goals.length = 0;
  let rushStart;
  await until([resting], () => {
    if (attacks.length >= 2) return true;
    if (!controls.has('forward') || !controls.has('sprint')) return false;
    rushStart ??= clock();
    if (clock() - rushStart < 1100) return false;
    assert.ok(uphillRunner.aim.x < 6);
    bot.entity.position = bot.entity.position.offset(-0.5, 0, 0);
    return false;
  }, offline, 3500, uphillRunner);
  assert.ok(!goals.some(Boolean));
  resetArena();
  // Successive rises hide the altar behind the second step.
  for (let x = 5; x <= 10; x++) for (let z = -3; z <= 3; z++) {
    const floor = Math.max(-4, 5 - x);
    for (let y = -1; y >= floor; y--) put(x, y, z, 'air');
    put(x, floor - 1, z, 'end_stone');
  }
  bot.entity.position = origin.offset(9, -4, 0);
  // Advance once per jump command. Sampling held keys on a separate 550 ms
  // timer can miss a 540 ms jump or count the same takeoff twice.
  let climbed = 0;
  uphillRunner.setControlState = function (key, pressed) {
    bot.setControlState.call(this, key, pressed);
    if (key === 'jump' && pressed && controls.has('forward') && this.aim.x < this.entity.position.x && climbed < 4) {
      climbed++;
      bot.entity.position = origin.offset(9 - climbed, climbed - 4, 0);
    }
  };
  await until([resting], () => {
    if (controls.has('jump')) assert.ok(controls.has('sprint'));
    return attacks.some(([id]) => id === resting.id);
  }, offline, 4500, uphillRunner);
  assert.equal(climbed, 4);
  resetArena();
  // Stop an active cage approach even when the bot already holds its sword.
  const approaching = mob('ender_dragon', 0, 1170, 14);
  const breath = mob('area_effect_cloud', 29, 1171);
  const inBars = mob('end_crystal', 10, 1172, 12);
  for (const y of [12, 13]) put(12, y, 0, 'iron_bars');
  for (const phase of [3, 4, 5, 6, 7]) {
    approaching.metadata[16] = phase;
    assert.equal(plan([approaching, inBars]).action, 'melee');
  }
  approaching.metadata[16] = 0;
  bot.entity.position = origin.offset(30, 0, 0);
  goals.length = 0;
  const duelist = { ...bot, heldItem: sword, game: { dimension: 'the_end' } };
  let escaped = false, rushed = false, aligned = false;
  await until([approaching, inBars], () => {
    if (goals.some(Boolean) && !aligned) {
      assert.ok(Math.abs(goals.find(Boolean).entity.position.x) <= 5);
      aligned = true;
      bot.entity.position = origin.offset(17, 0, 0);
      goals.length = 0;
    } else if (aligned && goals.some(Boolean) && !escaped) {
      breath.position = bot.entity.position.offset(-1, 0, 0);
      bot.entities[breath.id] = breath;
      if (controls.has('sprint') && controls.has('forward') && duelist.aim.x > bot.entity.position.x) {
        escaped = true;
        delete bot.entities[breath.id];
        bot.entity.position = origin.offset(32, 0, 0);
        approaching.metadata[16] = 3;
      }
    } else if (escaped && controls.has('forward') && controls.has('sprint') && duelist.aim.x < 6) {
      rushed = true;
      // Advance only while the controller is actually driving toward the altar.
      const x = Math.max(3, bot.entity.position.x - 0.6);
      bot.entity.position = new Vec3(x, origin.y, origin.z);
      if (x <= 5) {
        approaching.metadata[16] = 6;
        approaching.position = origin.offset(0, 1, 0);
      }
    }
    return attacks.filter(([id]) => id === approaching.id).length >= 2;
  }, offline, 4500, duelist);
  assert.ok(aligned && escaped && rushed);
  assert.ok(bot.entity.position.distanceTo(approaching.position) <= 5.8);
  assert.deepEqual(attacks[0], [approaching.id, 'iron_sword']);
  resetArena();
  // A frozen approach to a cage must switch to an island viewpoint.
  resetArena();
  goals.length = 0;
  for (const y of [12, 13]) put(12, y, 0, 'iron_bars');
  const blockedBuilder = { ...bot, game: { dimension: 'the_end' } };
  await until([mob('ender_dragon', 24, 1261, 16), inBars],
    () => goals.some(g => g?.entity.position.x === 13) &&
      goals.some(g => g && Math.abs(g.entity.position.z) > 3), offline, 3200, blockedBuilder);

  goals.length = 0;
  bot.entity.position = origin.offset(0, 0, 36);
  const outerRunner = { ...bot, game: { dimension: 'the_end' } };
  let offsetMs = 0;
  try {
    Date.now = () => clock() + offsetMs;
    await until([mob('ender_dragon', 24, 1404, 16), inBars], () => {
      if (!goals.some(Boolean)) return false;
      offsetMs += 120;
      // Pathfinder can retry a stalled goal. Count actual destination changes.
      const path = goals.filter(Boolean).map(g => g.entity.position)
        .filter((p, i, all) => i === 0 || !p.equals(all[i - 1]));
      if (offsetMs < 6000 || path.at(-1)?.x !== 13) return false;
      assert.ok(path.filter(p => Math.abs(p.z) <= 5 && Math.abs(p.x) <= 5).length <= 2);
      assert.ok(path.filter(p => Math.abs(p.z) > 5).length <= 2);
      return true;
    }, offline, 3000, outerRunner);
  } finally { Date.now = clock; }
  resetArena();

  // Once only cages remain, keep advancing to the scaffold even when
  // crossing the island takes longer than the approach timeout.
  const lastCage = mob('end_crystal', 40, 1220, 12);
  const farCage = mob('end_crystal', -40, 1221, 12);
  for (const dy of [12, 13]) for (const x of [-38, 38]) put(x, dy, 0, 'iron_bars');
  const exposed = [mob('end_crystal', 2, 1222, 20), mob('end_crystal', 4, 1223, 22)];
  const patrol = mob('ender_dragon', 20, 1224, 24);
  const climber = { ...bot, game: { dimension: 'the_end' } };
  goals.length = 0;
  let walkMs = 0, walkedFrom;
  try {
    Date.now = () => clock() + walkMs;
    await until([patrol, lastCage, farCage, ...exposed], () => {
      if (used.length && !walkedFrom) {
        for (const e of exposed) delete bot.entities[e.id];
        bot.entity.position = origin.offset(20, 0, 0);
        walkedFrom = clock();
      }
      const goal = goals.findLast(Boolean)?.entity.position;
      if (goal?.x === 37 && bot.entity.position.x < 37 && clock() - walkedFrom > walkMs / 25) {
        bot.entity.position = bot.entity.position.offset(Math.min(3, 37.5 - bot.entity.position.x), 0, 0);
        walkMs += 2000;
      }
      return dug.filter(n => n === 'iron_bars').length === 2;
    }, offline, 3500, climber);
  } finally { Date.now = clock; }
  assert.ok(walkMs > 6000 && placed.length === 10);
  assert.deepEqual(digTools.slice(0, 2), ['iron_pickaxe', 'iron_pickaxe']);
  resetArena();
  const openCrystal = mob('end_crystal', 40, 1150, 22);
  const blockedCrystal = mob('end_crystal', 21, 1151, 15);
  const options = scan([openCrystal, blockedCrystal]);
  options.find(t => t.entity === blockedCrystal).blocked = true;
  assert.equal(decideTactics(options, { health: 20, canShoot: true }).target.entity, openCrystal);
  const landingDragon = mob('ender_dragon', 9, 1153, 9);
  landingDragon.velocity.y = -0.3;
  assert.equal(plan([landingDragon, openCrystal]).action, 'melee');
  goals.length = 0;
  let shift = 0;
  const flyingDragon = mob('ender_dragon', 34, 1152, 17);
  bot.world.raycast = (from, dir) => dir.y > 0.54 ? bot.blockAt(cell(8, -1)) : null;
  try {
    Date.now = () => clock() + shift;
    await until([flyingDragon, blockedCrystal], () => {
      if (goals.some(Boolean)) shift = 5100;
      return shift > 0 && used.includes(power);
    }, offline);
    assert.equal(bot.aim.x, flyingDragon.position.x);
  } finally { Date.now = clock; }

  // A server refusal when the placement cell looked empty must not cause
  // back-to-back jumps, even if the entire crowd stays within pillar range.
  resetArena();
  const originalPlace = bot.placeBlock;
  const attempts = [];
  bot.placeBlock = async function () {
    attempts.push(Date.now());
    this.entity.position = origin;
    this.entity.onGround = true;
    throw new Error('placement refused');
  };
  try {
    const nearby = Array.from({ length: 7 }, (_, i) => mob('zombie', 2.3 + i * 0.1, 950 + i));
    await until(nearby, () => attacks.length > 0, offline);
    assert.equal(jumpsWithBlocks, 0);
    assert.deepEqual(attacks[0], [950, 'iron_sword']);
    assert.equal(plan(nearby, { health: 5, canEat: true }).action, 'eat');
    for (const e of nearby) e.position = origin.offset(8, 0, 0);
    assert.notEqual(plan(nearby, { health: 11 }).action, 'pillar');
    let retryClock = 0;
    const delays = [2500, 5500, 9000];
    Date.now = () => clock() + retryClock;
    try {
      await until(nearby, () => {
        if (attempts.length >= 4) return true;
        if (attempts.length && Date.now() - attempts.at(-1) >= 150) retryClock += 200;
        return false;
      }, offline, 8500, { ...bot });
    } finally { Date.now = clock; }
    for (const [i, delay] of delays.entries()) assert.ok(attempts[i + 1] - attempts[i] >= delay);
    assert.equal(jumpsWithBlocks, 4);
  } finally {
    bot.placeBlock = originalPlace;
  }
  return { altarReach: 5.8, limitedOrbit: true, netherDirectDrop: true, safeDrop20: true, forestBowSword: true,
    followAndToolRestored: true, boundedPickRetries: true, pillarDescent: true, protectedSupport: true, canopySightline: true,
    cageProgressMs: elapsed, airborneJumpReleased: released, guardedWindow: true, perchRecovery: phase === 6,
    continuousDraw, stagnantDescent: advance >= 12500, overlappingCloudEscape: true,
    noPickSteps: steps, digLocked: locked, registryFood: true, potionsAndOffhand: true, wardenSniper: aimedDown, supplyReentry: true,
    breathProgress: true, uphillRush: climbed, screenedGhastDescent: true, archerRush: true,
    combatPickaxe: true, bucketDescent: true, trappedBreath: true, sustainedBreakout: true, netherSweepHeight: 3,
    fractionalPillar: true, downhillEscape: true, sustainedJump: true, movingSword: true,
    pursuit56: true, singleSessionQuota: true, breathStep: true, blastShield: true,
    earlyRaidPillar: true, cliffStrafe: true, lowStep: stepped, postBossPursuit: retrieved, dragonRush: rushed, breathPreemption: escaped, supplyRespawn: true,
    forestPursuit: true, crystalSwitchMs: shift,
    escapingWithApple, crystalOrbit: true, cliffSteps: [2, 3, 4, 5],
    occupiedSweep: true, rejectedStackCooldown: true, innerCrystalApproach: true,
    dualSlits: true, protectedExit: true, slopePillar: true, sustainedDraw: true,
    cageAbortDescent: true, safeEndDrop: true, forestSweep: forest.length,
    regularQuota: 1, bossQuota: [3, 1], lowCeiling: true, airRaid: air.length,
    witherPhases: true, dragonPhases: true, cageDescent: true, confirmedConsumption: true,
    stalledPathReset: true, breathEscape: true, armoredCounterattack: true };
}

function checkHazardCooldown() {
  const warn = createHazardCooldown();
  const pit = { kind: 'pit', pos: new Vec3(1, 32, 1) };
  assert.equal(warn(pit, 'overworld', 0), true);
  assert.equal(warn(pit, 'overworld', 2500), false);
  assert.equal(warn({ ...pit, pos: pit.pos.offset(2, 0, 1) }, 'overworld', 30000), false);
  assert.equal(warn({ ...pit, kind: 'lava' }, 'overworld', 30000), true);
  assert.equal(warn(pit, 'the_nether', 30000), true);
  assert.equal(warn(pit, 'overworld', 90000), true);
  return { cliffCooldown: true, separateLava: true, separateDimensions: true };
}

function checkVoiceEchoFilter() {
  for (const noise of [' ', '？', '[雨声]', '谢谢观看！', '【背景音乐】']) {
    assert.equal(isNoiseTranscript(noise), true);
  }
  for (const speech of ['跟我来！', '来', '嗯嗯', '哈哈哈哈', '好耶', '停']) {
    assert.equal(isNoiseTranscript(speech), false);
    assert.equal(isLikelyEchoTranscript(speech, [{ text: '好耶，我回来啦，先停在这儿喵', ts: 1 }], 100), false);
  }
  assert.equal(normalizeEchoText('  你好，GeminiCat！~ '), '你好geminicat');
  assert.equal(normalizeEchoText('？！...  '), '');

  const now = 1_700_000_000_000;
  const recent = [
    { text: '主人，我这就去帮你砍树啦！', norm: normalizeEchoText('主人，我这就去帮你砍树啦！'), ts: now - 3000 },
    { text: '欢迎回来喵~', ts: now - 30000 }, // expired (> 25000ms)
  ];

  // Empty/punctuation-only -> dropped
  assert.equal(isLikelyEchoTranscript('  ...？！ ', recent, now), true);
  // Exact match
  assert.equal(isLikelyEchoTranscript('主人，我这就去帮你砍树啦！', recent, now), true);
  // Punctuation/whitespace variation
  assert.equal(isLikelyEchoTranscript('主人我这就去帮你砍树啦', recent, now), true);
  // Substring echo
  assert.equal(isLikelyEchoTranscript('这就去帮你砍树啦', recent, now), true);
  // Short phrase overlap
  assert.equal(
    isLikelyEchoTranscript('主人你好呀', [{ text: '主人你好呀喵', ts: now - 1000 }], now),
    true
  );
  // Expired entry -> NOT filtered
  assert.equal(isLikelyEchoTranscript('欢迎回来喵', recent, now), false);
  // Genuinely new user speech -> NOT filtered
  assert.equal(isLikelyEchoTranscript('去帮我挖点铁矿石回来', recent, now), false);

  return { echoFilterVerified: true };
}

function check121DigTimePatch() {
  const mcData = minecraftData('1.21.11');
  const expectedId10Name = mcData.enchantments?.[10]?.name || '10';

  const compEnchants = normalizeItemEnchants(
    { enchants: { enchantments: [{ id: 10, level: 1 }] } },
    mcData
  );
  assert.ok(Array.isArray(compEnchants));
  assert.deepEqual(compEnchants, [{ name: expectedId10Name, lvl: 1 }]);

  const tooltipOnly = normalizeItemEnchants({ enchants: { showTooltip: true } }, mcData);
  assert.deepEqual(tooltipOnly, []);

  const levelsObj = normalizeItemEnchants(
    { enchants: { levels: { 'minecraft:efficiency': 4 } } },
    mcData
  );
  assert.deepEqual(levelsObj, [{ name: 'efficiency', lvl: 4 }]);

  const throwingWithMap = normalizeItemEnchants(
    {
      get enchants() {
        throw new Error('unsupported');
      },
      componentMap: new Map([
        ['enchantments', { data: { enchantments: [{ id: 'minecraft:efficiency', level: 2 }] } }],
      ]),
    },
    mcData
  );
  assert.deepEqual(throwingWithMap, [{ name: 'efficiency', lvl: 2 }]);

  const mockBlock = {
    name: 'oak_log',
    digTime(heldItemType, creative, inWater, notOnGround, enchantments = []) {
      let eff = 0;
      for (const enchInfo of enchantments) {
        if (typeof enchInfo?.name === 'string' && enchInfo.name.includes('efficiency')) {
          eff = enchInfo.lvl;
        }
      }
      assert.ok(heldItemType > 0);
      assert.equal(creative, false);
      assert.equal(inWater, false);
      assert.equal(notOnGround, false);
      return Math.max(50, 750 - eff * 100);
    },
  };

  const mockBot = {
    registry: mcData,
    heldItem: {
      type: mcData.itemsByName?.stone_axe?.id || 1,
      enchants: { enchantments: [{ id: 10, level: 1 }] },
    },
    inventory: {
      slots: {
        5: { enchants: { showTooltip: true } },
      },
    },
    getEquipmentDestSlot: () => 5,
    game: { gameMode: 'survival' },
    entity: { isInWater: false, onGround: true, effects: {} },
    digTime() {
      throw new TypeError('enchantments is not iterable');
    },
  };

  patchBotDigTimeFor121(mockBot);
  patchBotDigTimeFor121(mockBot); // idempotent
  assert.equal(mockBot._digTimePatched121, true);
  const dt = mockBot.digTime(mockBlock);
  assert.ok(Number.isFinite(dt) && dt > 0, `Expected positive finite digTime, got ${dt}`);

  return { normalizedId10: expectedId10Name, digTimeMs: dt };
}

async function checkChoresNullSafety() {
  const mcData = minecraftData('1.21.11');
  const waterId = mcData.blocksByName.water.id;
  let findBlocksCalledWith = null;

  const blockMap = new Map([
    ['0,63,0', { name: 'grass_block', boundingBox: 'block' }],
    ['-1,63,1', { name: 'water', position: new Vec3(-1, 63, 1) }],
    ['-1,64,1', { name: 'stone', position: new Vec3(-1, 64, 1) }], // covered water -> skip
    ['2,63,3', { name: 'water' }], ['3,63,2', { name: 'water' }], ['3,63,3', { name: 'water' }],
    ['10,63,10', { name: 'water', position: new Vec3(10, 63, 10) }],
    ['10,64,10', { name: 'air', position: new Vec3(10, 64, 10) }],
    ['2,63,2', { name: 'water', position: new Vec3(2, 63, 2) }],
    ['2,64,2', { name: 'air', position: new Vec3(2, 64, 2) }], // closest open water
  ]);

  let lookedAtPos = null;
  const mockFishBot = {
    registry: mcData,
    entity: { position: new Vec3(0, 64, 0) },
    inventory: {
      items: () => [{ name: 'fishing_rod', count: 1 }],
    },
    findBlock() {
      throw new Error('Legacy findBlock must not be called in runFishingChore');
    },
    findBlocks(opts) {
      findBlocksCalledWith = opts;
      return [new Vec3(-1, 63, 1), new Vec3(10, 63, 10), new Vec3(2, 63, 2)];
    },
    blockAt(pos) {
      if (!pos) return null;
      return blockMap.get(`${pos.x},${pos.y},${pos.z}`) || { name: 'air', position: pos };
    },
    async equip(item) { this.heldItem = item; },
    async lookAt(pos) {
      lookedAtPos = pos;
    },
    async fish() {},
  };

  const fishRes = await choresMod.runFishingChore(mockFishBot, { maxCasts: 1 });
  assert.equal(findBlocksCalledWith.matching, waterId);
  assert.equal(fishRes.ok, true);
  assert.equal(fishRes.casts, 1);
  assert.ok(lookedAtPos && Math.floor(lookedAtPos.x) === 2 && Math.floor(lookedAtPos.z) === 2);

  // Verify runFarmingChore handles null / nameless blocks in matching callback safely
  const mockFarmBot = {
    entity: { position: new Vec3(0, 64, 0) },
    findBlocks({ matching }) {
      assert.equal(matching(null), false);
      assert.equal(matching({}), false);
      assert.equal(matching({ name: null }), false);
      return [];
    },
  };
  const farmRes = await choresMod.runFarmingChore(mockFarmBot);
  assert.equal(farmRes.ok, false);
  assert.equal(farmRes.reason, 'no_mature_crops');

  return { fishingWaterId: waterId, selectedWater: [2, 63, 2] };
}

async function checkIssue104Chores() {
  const registry = minecraftData('1.21.11');
  const home = new Vec3(0, 64, 0);
  const hall = home.offset(-3, 0, 0), old = home.offset(-1, 0, 0);
  const baseState = {
    getWarehouses: () => [{ dimension: 'overworld', world: 'world', minX: -3, maxX: -3,
      minY: 64, maxY: 64, minZ: 0, maxZ: 0 }],
    isWarehouseChest: p => p.equals(hall), getSharedChests: () => [hall, old],
    registerSharedChest() {}, upsertSharedChest() {},
  };
  const bag = [], opened = [], dug = [], planted = [], cells = new Map();
  const add = (name, count = 1, attrs) => {
    const item = { name, count, type: registry.itemsByName[name].id, slot: bag.length + 9, ...attrs };
    bag.push(item);
    return item;
  };
  const put = (p, name, props = {}) => cells.set(p.toString(), {
    position: p, name, type: registry.blocksByName[name].id, boundingBox: registry.blocksByName[name].boundingBox,
    getProperties: () => props,
  });
  const bot = Object.assign(new EventEmitter(), {
    registry, game: { dimension: 'overworld' }, health: 20, entities: {}, _opKitContext: { baseState },
    entity: { position: home, onGround: true, id: 10 },
    inventory: { items: () => [...bag], slots: [], emptySlotCount: () => bag.length >= 3 ? 2 : 5 },
    blockAt(p) {
      const name = p.y === 63 ? 'grass_block' : 'air';
      return cells.get(p.floored().toString()) ?? { position: p.floored(), name, boundingBox: p.y === 63 ? 'block' : 'empty' };
    },
    findBlocks({ matching }) {
      return [...cells.values()].filter(b => typeof matching === 'function' ? matching(b) :
        Array.isArray(matching) ? matching.includes(b.type) : matching === b.type).map(b => b.position);
    },
    pathfinder: { setGoal() {}, setMovements(m) { this.moves = m; }, async goto(g) {
      if (g.goals) g = g.goals[0];
      bot.entity.position = new Vec3(g.x, g.y, g.z);
    } },
    async openContainer({ position }) {
      opened.push(position);
      return { close() {}, containerItems: () => [], async deposit(type, _, qty) {
        const i = bag.findIndex(it => it.type === type);
        assert.ok(i >= 0 && qty <= bag[i].count);
        bag[i].count -= qty;
        if (!bag[i].count) bag.splice(i, 1);
      } };
    },
    canSeeBlock: () => true, canDigBlock: () => true, clearControlStates() {},
    async equip(item) { this.heldItem = item; }, async lookAt() {},
    async dig(b) {
      dug.push(b.name);
      put(b.position, 'air');
      if (b.name === 'nether_wart') add('nether_wart', 3);
      if (b.name.endsWith('_log')) add(b.name);
    },
    async placeBlock(soil, face) {
      const name = this.heldItem.name;
      planted.push(name);
      put(soil.position.plus(face), name === 'wheat_seeds' ? 'wheat' : name, { age: 0 });
      this.heldItem.count--;
    },
  });
  const reset = () => {
    cells.clear();
    bot.entity.position = home;
    bot.heldItem = null;
    opened.length = dug.length = planted.length = bag.length = 0;
    put(old, 'chest');
    put(hall, 'barrel');
  };
  reset();
  const seeds = add('wheat_seeds', 16);
  const hoe = add('iron_hoe');
  add('wheat', 20);
  put(home.offset(4, 0, 0), 'wheat', { age: 7 });
  put(home.offset(4, -1, 0), 'farmland');
  put(home.offset(5, 0, 0), 'nether_wart', { age: 3 });
  put(home.offset(5, -1, 0), 'soul_sand');
  const farm = await choresMod.runFarmingChore(bot);
  assert.equal(farm.harvested, 2);
  assert.equal(farm.replanted, 2);
  assert.deepEqual(planted, ['wheat_seeds', 'nether_wart']);
  assert.ok(bag.includes(hoe) && seeds.count === 7);
  assert.ok(opened.length && opened.every(p => hall.equals(p)));
  assert.equal(bot.pathfinder.moves.allowParkour, false);
  assert.equal(bot.pathfinder.moves.allowSprinting, false);
  reset();
  const axe = add('iron_axe'), saplings = add('dark_oak_sapling', 12);
  add('dark_oak_log', 20);
  for (const x of [1, 2]) for (const z of [0, 1]) for (const y of [0, 1, 2]) {
    put(home.offset(x, y, z), 'dark_oak_log', { axis: 'y' });
  }
  const leaf = home.offset(0, 1, 1);
  put(leaf, 'dark_oak_leaves', { persistent: false });
  bot.world = { raycast: () => bot.blockAt(leaf).name === 'air' ? null : bot.blockAt(leaf) };
  put(home.offset(0, 0, -2), 'oak_log', { axis: 'x' });
  put(home.offset(0, 0, -3), 'birch_log', { axis: 'y' });
  bot._isProtectedBuildingBlock = (x, y, z) => z === -3;
  const wood = await mineMacro(bot, { target: 'woodcut', count: 1 });
  assert.equal(wood.mined, 12);
  assert.equal(dug[0], 'dark_oak_leaves');
  assert.ok(dug.slice(1).every(n => n === 'dark_oak_log'));
  assert.deepEqual(planted, Array(4).fill('dark_oak_sapling'));
  assert.ok(bag.includes(axe) && saplings.count === 0);
  assert.ok(opened.length && opened.every(p => hall.equals(p)));
  assert.equal((await mineMacro(bot, { target: 'log', count: 1 })).mined, 0);
  reset();
  add('iron_axe');
  add('oak_sapling', 2);
  for (let y = 0; y < 7; y++) put(home.offset(1, y, 0), 'oak_log', { axis: 'y' });
  const tall = await mineMacro(bot, { target: 'chop', count: 1 });
  assert.equal(tall.mined, 7, 'use the stump to reach the final high log');
  assert.deepEqual(planted, ['oak_sapling']);
  reset();
  const plain = add('fishing_rod');
  const best = add('fishing_rod', 1, { componentMap: new Map([['enchantments', { data: {
    levels: { 'minecraft:luck_of_the_sea': 2, lure: 3, mending: 1, unbreaking: 3 },
  } }]]) });
  add('cod', 16);
  for (const x of [2, 3]) for (const z of [0, 1]) put(home.offset(x, -1, z), 'water');
  put(home.offset(1, -1, -1), 'lava');
  const water = home.offset(2, -1, 0);
  assert.equal(choresMod.scoreOpenWaterSpot(bot, home.offset(1, -1, 0)), 0);
  const sky = choresMod.scoreOpenWaterSpot(bot, water);
  put(water.offset(0, 4, 0), 'stone');
  assert.ok(choresMod.scoreOpenWaterSpot(bot, water) < sky);
  put(water.offset(0, 4, 0), 'air');
  let tries = 0, reeled = 0;
  bot.entities[21] = { name: 'fishing_bobber', ownerId: 11, position: water };
  bot.activateItem = () => { reeled++; delete bot.entities[22]; };
  bot.fish = async () => {
    assert.equal(bot.heldItem, best);
    tries++;
    if (tries === 2) bot.entities[22] = { name: 'fishing_bobber', ownerId: 10, position: home };
    if (tries < 3) return new Promise(() => {});
    add('cod');
  };
  const fish = await choresMod.runFishingChore(bot, { maxCasts: 2 });
  assert.deepEqual([tries, reeled, fish.casts, fish.caught], [4, 1, 2, 2]);
  assert.ok(bot.entities[21] && bag.includes(plain) && bag.includes(best));
  assert.ok(opened.length && opened.every(p => hall.equals(p)));
  // Reproduce index.js sampling before and after each batch with the same
  // work signal. A deposit between two catches must not erase either one.
  const retries = tries - fish.casts;
  const options = { signal: AbortSignal.timeout(8000), maxCasts: 2, onRareLoot() {} };
  let counted = 0, previous = 0;
  for (let i = 0; i < 3; i++) {
    const batch = await choresMod.runFishingChore(bot, options);
    const current = bag.filter(item => item.name === 'cod').reduce((sum, it) => sum + it.count, 0);
    counted += Math.max(0, current - previous);
    previous = current;
    assert.equal(batch.casts, i === 1 ? 0 : 1);
  }
  assert.equal(counted, 2);
  return { farm, wood, tall, fish, counted, bobberRetries: retries };
}

async function checkMineAndFishEndToEnd() {
  const mcData = minecraftData('1.21.11');
  const makeBlock = (name, pos) => ({
    name,
    type: mcData.blocksByName[name]?.id ?? 1,
    position: pos.clone(),
    boundingBox: name === 'air' ? 'empty' : 'block',
    digTime(heldItemType, creative, inWater, notOnGround, enchantments = []) {
      assert.ok(Array.isArray(enchantments), 'enchantments passed to block.digTime must be iterable array');
      assert.ok(heldItemType > 0, 'Expected valid tool item type');
      assert.equal(creative, false);
      assert.equal(inWater, false);
      assert.equal(notOnGround, false);
      return 80;
    },
  });

  // 1) Tree chopping + 2) Ore mining with MC 1.21.11 non-iterable enchants
  const blockMap = new Map([
    ['2,63,0', makeBlock('dirt', new Vec3(2, 63, 0))],
    ['0,63,0', makeBlock('grass_block', new Vec3(0, 63, 0))],
    ['2,63,3', makeBlock('water', new Vec3(2, 63, 3))],
    ['3,63,2', makeBlock('water', new Vec3(3, 63, 2))],
    ['3,63,3', makeBlock('water', new Vec3(3, 63, 3))],
    ['2,64,0', makeBlock('oak_log', new Vec3(2, 64, 0))],
    ['2,65,0', makeBlock('oak_log', new Vec3(2, 65, 0))],
    ['-2,64,0', makeBlock('coal_ore', new Vec3(-2, 64, 0))],
    ['-1,64,0', makeBlock('air', new Vec3(-1, 64, 0))], // exposed to air
    ['2,63,2', makeBlock('water', new Vec3(2, 63, 2))],
    ['2,64,2', makeBlock('air', new Vec3(2, 64, 2))],
  ]);

  const axeItem = {
    name: 'stone_axe',
    type: mcData.itemsByName.stone_axe.id,
    count: 1,
    enchants: { enchantments: [{ id: 10, level: 1 }] },
  };
  const pickItem = {
    name: 'stone_pickaxe',
    type: mcData.itemsByName.stone_pickaxe.id,
    count: 1,
    enchants: { enchantments: [{ id: 10, level: 1 }] },
  };
  const rodItem = {
    name: 'fishing_rod',
    type: mcData.itemsByName.fishing_rod.id,
    count: 1,
  };

  let fishCastCount = 0;
  const mockBot = {
    username: 'GeminiCat',
    registry: mcData,
    entity: { position: new Vec3(0, 64, 0), isInWater: false, onGround: true, effects: {} },
    entities: {},
    game: { gameMode: 'survival' },
    heldItem: null,
    inventory: {
      items: () => [axeItem, pickItem, rodItem],
      slots: {},
    },
    getEquipmentDestSlot: () => 5,
    pathfinder: { setGoal() {}, goto: async () => {} },
    setControlState() {},
    clearControlStates() {},
    canDigBlock: () => true,
    digTime() {
      throw new TypeError('enchantments is not iterable');
    },
    findBlocks({ matching }) {
      const idSet = new Set(Array.isArray(matching) ? matching : [matching]);
      const out = [];
      for (const blk of blockMap.values()) {
        if (typeof matching === 'function' ? matching(blk) : idSet.has(blk.type)) {
          out.push(blk.position.clone());
        }
      }
      return out;
    },
    blockAt(pos) {
      if (!pos) return null;
      const key = `${Math.floor(pos.x)},${Math.floor(pos.y)},${Math.floor(pos.z)}`;
      return blockMap.get(key) || makeBlock('air', pos);
    },
    async equip(item) {
      mockBot.heldItem = item;
    },
    async lookAt() {},
    async dig(block) {
      const dt = mockBot.digTime(block);
      assert.ok(Number.isFinite(dt) && dt > 0);
      const key = `${block.position.x},${block.position.y},${block.position.z}`;
      blockMap.set(key, makeBlock('air', block.position));
    },
    async fish() {
      fishCastCount += 1;
    },
  };

  const chopRes = await mineMacro(mockBot, { target: 'log', count: 2 });
  assert.equal(chopRes.ok, true, `Expected chop ok, got ${JSON.stringify(chopRes)}`);
  assert.equal(chopRes.mined, 2, `Expected 2 logs chopped, got ${chopRes.mined}`);
  assert.equal(mockBot._digTimePatched121, true);

  const oreRes = await mineMacro(mockBot, { target: 'coal', count: 1 });
  assert.equal(oreRes.ok, true, `Expected coal mining ok, got ${JSON.stringify(oreRes)}`);
  assert.equal(oreRes.mined, 1, `Expected 1 coal_ore mined, got ${oreRes.mined}`);

  const fishRes = await choresMod.runFishingChore(mockBot, { maxCasts: 1 });
  assert.equal(fishRes.ok, true, `Expected fishing ok, got ${JSON.stringify(fishRes)}`);
  assert.equal(fishRes.casts, 1);
  assert.equal(fishCastCount, 1);

  return {
    choppedLogs: chopRes.mined,
    minedCoalOre: oreRes.mined,
    fishedCasts: fishRes.casts,
  };
}

async function checkGiftTeleportAndBack() {
  const mcData = minecraftData('1.21.11');

  // 1) giveMacro when player is 40 blocks away -> /tpa -> toss -> wait -> /back
  {
    const events = [];
    const diamondItem = { name: 'diamond', type: mcData.itemsByName.diamond.id, count: 3, slot: 9 };
    const bot = Object.assign(new EventEmitter(), {
      username: 'GeminiCat',
      registry: mcData,
      entity: { position: new Vec3(0, 64, 0) },
      players: {
        OwnerPlayer: {
          username: 'OwnerPlayer',
          entity: { position: new Vec3(40, 64, 0), height: 1.8 },
        },
      },
      inventory: { items: () => [diamondItem] },
      pathfinder: { setGoal() {}, goto: async () => {} },
      chat(msg) {
        events.push({ kind: 'chat', msg });
        if (msg === '/tpa OwnerPlayer') {
          bot.entity.position = new Vec3(38, 64, 0);
        } else if (msg === '/back') {
          bot.entity.position = new Vec3(0, 64, 0);
          bot.emit('forcedMove');
        }
      },
      async lookAt() {
        events.push({ kind: 'lookAt' });
      },
      async toss(type, _meta, count) {
        events.push({
          kind: 'toss',
          type,
          count,
          dist: bot.entity.position.distanceTo(bot.players.OwnerPlayer.entity.position),
        });
      },
    });

    const res = await giveMacro(bot, {
      item: 'diamond',
      count: 2,
      player: 'OwnerPlayer',
      waitAfterGiftMs: 20,
    });
    assert.equal(res.ok, true);
    assert.equal(res.teleported, true);
    assert.equal(res.returnedBack, true);
    assert.equal(res.count, 2);

    const tpaIdx = events.findIndex((e) => e.kind === 'chat' && e.msg === '/tpa OwnerPlayer');
    const tossIdx = events.findIndex((e) => e.kind === 'toss');
    const backIdx = events.findIndex((e) => e.kind === 'chat' && e.msg === '/back');
    assert.ok(tpaIdx >= 0, 'Expected /tpa OwnerPlayer command');
    assert.ok(tossIdx > tpaIdx, 'Expected toss AFTER /tpa arrival');
    assert.ok(backIdx > tossIdx, 'Expected /back AFTER toss');
    assert.ok(events[tossIdx].dist <= 6, 'Expected toss within 6 blocks');
    assert.equal(bot.entity.position.x, 0, 'Expected bot returned to start X after /back');

    // 送达与回程是两件事。没看到回程位移时不能再补发 /back，也不能重送物品。
    events.length = 0;
    const chat = bot.chat;
    bot.chat = msg => msg === '/back' ? events.push({ kind: 'chat', msg }) : chat(msg);
    const unsure = await giveMacro(bot, { item: 'diamond', count: 1, player: 'OwnerPlayer', waitAfterGiftMs: 20 });
    assert.equal(unsure.ok, true);
    assert.equal(unsure.returnedBack, false);
    assert.equal(events.filter(e => e.msg === '/back').length, 1);
    assert.equal(events.filter(e => e.kind === 'toss').length, 1);
  }

  // 2) giveMacro when player is already 2 blocks away -> NO /tpa, NO /back
  {
    const chats = [];
    let tossCount = 0;
    const diamondItem = { name: 'diamond', type: mcData.itemsByName.diamond.id, count: 2, slot: 9 };
    const bot = {
      username: 'GeminiCat',
      registry: mcData,
      entity: { position: new Vec3(0, 64, 0) },
      players: {
        OwnerPlayer: {
          username: 'OwnerPlayer',
          entity: { position: new Vec3(2, 64, 0), height: 1.8 },
        },
      },
      inventory: { items: () => [diamondItem] },
      chat(msg) {
        chats.push(msg);
      },
      async lookAt() {},
      async toss() {
        tossCount += 1;
      },
    };
    const res = await giveMacro(bot, {
      item: 'diamond',
      count: 1,
      player: 'OwnerPlayer',
      waitAfterGiftMs: 20,
    });
    assert.equal(res.ok, true);
    assert.equal(res.teleported, false);
    assert.equal(res.returnedBack, false);
    assert.equal(tossCount, 1);
    assert.equal(chats.some((c) => c.startsWith('/tpa') || c === '/back'), false);
  }

  // 3) giveMacro when player stays unreachable after TP -> NEVER toss
  {
    const chats = [];
    let tossCalls = 0;
    const diamondItem = { name: 'diamond', type: mcData.itemsByName.diamond.id, count: 1, slot: 9 };
    const bot = {
      username: 'GeminiCat',
      registry: mcData,
      entity: { position: new Vec3(0, 64, 0) },
      players: {
        OwnerPlayer: {
          username: 'OwnerPlayer',
          entity: null,
        },
      },
      inventory: { items: () => [diamondItem] },
      chat(msg) {
        chats.push(msg);
      },
      async lookAt() {},
      async toss() {
        tossCalls += 1;
      },
    };
    const res = await giveMacro(bot, {
      item: 'diamond',
      count: 1,
      player: 'OwnerPlayer',
      waitAfterGiftMs: 20,
    });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'player_not_reachable');
    assert.equal(tossCalls, 0, 'Must NEVER toss onto empty ground when player unreachable');
    assert.ok(chats.includes('/tpa OwnerPlayer'));
    assert.ok(chats.includes('/minecraft:tp GeminiCat OwnerPlayer'));
  }

  // 4) giftMillenaireFood when owner entity is unloaded -> /millfood bot -> /tpa -> tossStack -> wait -> /back
  {
    const events = [];
    const invItems = [];
    const bot = Object.assign(new EventEmitter(), {
      username: 'GeminiCat',
      registry: mcData,
      entity: { position: new Vec3(0, 64, 0) },
      players: {
        OwnerPlayer: {
          username: 'OwnerPlayer',
          entity: null,
        },
      },
      inventory: { items: () => invItems },
      pathfinder: { setGoal() {}, goto: async () => {} },
      chat(msg) {
        events.push({ kind: 'chat', msg });
        if (msg.startsWith('/millfood GeminiCat ')) {
          invItems.push({
            name: 'cooked_beef',
            type: mcData.itemsByName.cooked_beef.id,
            count: 2,
            slot: 10,
            custom_data: { mill_food: 1, tripes: 1 },
          });
        } else if (msg === '/tpa OwnerPlayer') {
          bot.players.OwnerPlayer.entity = { position: new Vec3(100, 64, 0), height: 1.8 };
          bot.entity.position = new Vec3(98, 64, 0);
        } else if (msg === '/back') {
          bot.entity.position = new Vec3(0, 64, 0);
          bot.emit('forcedMove');
        }
      },
      async equip() {},
      async lookAt() {},
      async tossStack(item) {
        events.push({ kind: 'tossStack', itemName: item.name, count: item.count });
      },
    });

    const foodRes = await giftMillenaireFood(bot, {
      query: 'tripes',
      ownerName: 'OwnerPlayer',
      waitAfterGiftMs: 20,
      offerDurationMs: 200,
    });
    assert.equal(foodRes.ok, true);
    assert.equal(foodRes.deliveredMode, 'tp_tossed_back');
    assert.equal(foodRes.teleported, true);
    assert.equal(foodRes.returnedBack, true);

    const tpaIdx = events.findIndex((e) => e.kind === 'chat' && e.msg === '/tpa OwnerPlayer');
    const tossIdx = events.findIndex((e) => e.kind === 'tossStack');
    const backIdx = events.findIndex((e) => e.kind === 'chat' && e.msg === '/back');
    assert.ok(tpaIdx >= 0);
    assert.ok(tossIdx > tpaIdx);
    assert.ok(backIdx > tossIdx);
  }

  return {
    giveRemoteTpBackVerified: true,
    giveNearbyNoTpVerified: true,
    giveUnreachableNoTossVerified: true,
    millFoodTpBackVerified: true,
  };
}

function buildSyntheticMono24kWav(durationMs = 120) {
  const sampleRate = 24000;
  const sampleCount = Math.floor((sampleRate * durationMs) / 1000);
  const pcmBytes = sampleCount * 2;
  const wav = Buffer.alloc(44 + pcmBytes);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + pcmBytes, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(pcmBytes, 40);
  for (let i = 0; i < sampleCount; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 12000);
    wav.writeInt16LE(val, 44 + i * 2);
  }
  return wav;
}

async function checkPluggableTtsProvider() {
  const disabledRes = await synthesizeTtsPcm48k('测试语音关闭', {
    configOverride: { enabled: false, provider: 'disabled' },
  });
  assert.equal(disabledRes.ok, false);
  assert.equal(disabledRes.pcm, null);
  assert.equal(disabledRes.reason, 'tts_disabled');

  assert.equal(isTtsEnabled({ enabled: false, provider: 'disabled' }), false);

  const pubStatus = getPublicTtsStatus({
    enabled: true,
    provider: 'openai_compatible',
    baseUrl: 'http://127.0.0.1:1',
    apiKey: 'secret-test-key',
  });
  assert.equal(pubStatus.apiKeyConfigured, true);
  assert.equal(pubStatus.ready, true);
  assert.equal('apiKey' in pubStatus, false);
  assert.equal(JSON.stringify(pubStatus).includes('secret-test-key'), false);

  const wavBuf = buildSyntheticMono24kWav(120);
  let openAiReqInfo = null;
  let customReqInfo = null;

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk.toString('utf8'); });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch {}
      if (req.url === '/v1/audio/speech' && req.method === 'POST') {
        openAiReqInfo = {
          url: req.url,
          auth: req.headers.authorization,
          body,
        };
        res.writeHead(200, { 'Content-Type': 'audio/wav' });
        res.end(wavBuf);
        return;
      }
      if (req.url === '/custom-tts' && req.method === 'POST') {
        customReqInfo = {
          url: req.url,
          auth: req.headers.authorization,
          body,
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ audio_base64: wavBuf.toString('base64') }));
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    assert.ok(port > 0, 'Mock TTS server failed to bind port');

    const openAiRes = await synthesizeTtsPcm48k('测试兼容接口', {
      configOverride: {
        enabled: true,
        provider: 'openai_compatible',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'mock-bearer-token',
        model: 'fish-speech',
        voice: 'mia-custom',
        format: 'wav',
      },
    });
    assert.equal(openAiRes.ok, true);
    assert.equal(openAiRes.provider, 'openai_compatible');
    assert.ok(openAiRes.pcm instanceof Int16Array && openAiRes.pcm.length > 4800);
    assert.equal(openAiReqInfo?.url, '/v1/audio/speech');
    assert.equal(openAiReqInfo?.auth, 'Bearer mock-bearer-token');
    assert.equal(openAiReqInfo?.body?.model, 'fish-speech');
    assert.equal(openAiReqInfo?.body?.input, '测试兼容接口');
    assert.equal(openAiReqInfo?.body?.voice, 'mia-custom');
    assert.equal(openAiReqInfo?.body?.response_format, 'wav');

    const customRes = await synthesizeTtsPcm48k('测试自定义接口', {
      moodStyle: '温柔',
      configOverride: {
        enabled: true,
        provider: 'http_custom',
        baseUrl: `http://127.0.0.1:${port}/custom-tts`,
        model: 'cosyvoice',
        voice: 'catgirl',
        format: 'wav',
      },
    });
    assert.equal(customRes.ok, true);
    assert.equal(customRes.provider, 'http_custom');
    assert.ok(customRes.pcm instanceof Int16Array && customRes.pcm.length > 4800);
    assert.equal(customReqInfo?.url, '/custom-tts');
    assert.equal(customReqInfo?.body?.text, '测试自定义接口');

    return {
      disabledReason: disabledRes.reason,
      openAiSamples48k: openAiRes.pcm.length,
      customSamples48k: customRes.pcm.length,
    };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function checkIssue109() {
  const { SandwichContextManager } = await import('../src/contextManager.js');
  const { buildWorldSnapshot, updateProactiveState, findEnvironmentBlocks } = await import('../src/snapshot.js');
  // 单值区段也可能全是目标。保护 128 格边界、同距离排序和原始区段。
  const emptySection = Object.freeze({ data: Object.freeze({ value: 0 }) });
  const logsSection = Object.freeze({ data: Object.freeze({ value: 1 }) });
  const testBot = {
    entity: { position: new Vec3(0, 0, 0) }, game: { minY: -64, height: 384 },
    registry: { blocksByStateId: [{ id: 0 }, { id: 7 }] },
    world: { getColumn(x, z) { return { sections: { 4: x === 8 && z === 0 ? logsSection : emptySection } }; } },
    findBlocks: () => { throw new Error('unexpected native scan'); },
  };
  const search = maxDistance => findEnvironmentBlocks(testBot, { matching: [7], maxDistance, count: 2 });
  assert.deepEqual(search(127), []);
  assert.deepEqual(search(128), [new Vec3(128, 0, 0)]);
  assert.deepEqual(search(129), [new Vec3(128, 0, 0), new Vec3(128, 0, 1)]);
  testBot.findBlocks = opts => opts.useExtraInfo ? ['native'] : [];
  assert.deepEqual(findEnvironmentBlocks(testBot, { matching: () => true, useExtraInfo: true }), ['native']);
  const { ALLOWED_ACTIONS, requestSlowPlan, getPlannerTelemetry } = await import('../src/plannerBridge.js');
  const ctx = new SandwichContextManager(path.join(tempRoot, 'planner.json'), {
    structuredMemory: {
      getLandmarks: () => [{ name: '北岸', x: 4, y: 64, z: 8 }],
      getEpisodes: () => [{ summary: '刚收了麦子' }],
    },
    millenaireBuilder: { getStatus: () => ({ buildings: [{ name: '小屋' }] }) },
  });
  ctx.memories = [{ fact: '爱吃苹果' }];
  ctx.pushChat('Alice', '看看这里');
  ctx.pushOutcome('采集完成');
  ctx.recentOutcomes[0].ts = new Date(Date.now() - 35000).toISOString();
  ctx.updateSnapshot({ time: 'night', pos: [37, 65, 79], ownerActivity: { activity: 'building' } });
  const one = ctx.buildPlannerPayload({ type: 'chat', ts: 1111 });
  const event = { type: 'proactive_idle_tick', ts: 2222 };
  ctx.updateSnapshot({ time: 'day', pos: [17, 24, 43], ownerActivity: { activity: 'fishing' }, proactiveState: {} });
  const two = ctx.buildPlannerPayload(event);
  assert.deepEqual(Buffer.from(one.systemPrompt), Buffer.from(two.systemPrompt));
  assert.notEqual(one.userPrompt, two.userPrompt);
  assert.equal(ctx.buildPlannerPrompt(event), two.systemPrompt + '\n\n' + two.userPrompt);
  assert.equal(ctx.buildPlannerPrompt(event), two.fullPrompt);
  assert.doesNotMatch(one.systemPrompt, /1111|北岸|爱吃苹果|37,65,79|刚收了麦子/);
  assert.deepEqual(JSON.parse(two.userPrompt.split('# 世界快照\n')[1].split('\n')[0]), ctx.latestSnapshot);
  assert.equal(ALLOWED_ACTIONS.size, 34);
  for (const action of ALLOWED_ACTIONS) assert.ok(two.systemPrompt.includes(action + ' {'), action);
  assert.doesNotMatch(two.userPrompt, /\(\d+[sm]前\)/);
  let at = -1;
  for (const title of ['长期记忆','地标','世界快照','村庄状态','情绪','近期经历','近期计划结果','环境与触发指引','近期对话','唤醒事件']) {
    const next = two.userPrompt.indexOf('# ' + title);
    assert.ok(next > at, title);
    at = next;
  }

  const originalFetch = globalThis.fetch;
  const env = { PLANNER_BACKEND: 'deepseek', DEEPSEEK_API_KEY: 'fixture', GEMINI_API_KEY: 'fixture' };
  const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, env);
    for (const [backend, usage, expected] of [
      ['deepseek', { usage: { prompt_tokens_details: { cached_tokens: 123 } } }, 123],
      ['deepseek', { usage: { prompt_cache_hit_tokens: 45 } }, 45],
      ['gemini', { usageMetadata: { cachedContentTokenCount: 67 } }, 67],
      ['deepseek', { usage: { prompt_cache_hit_tokens: 0 } }, 0],
      ['deepseek', {}, null],
    ]) {
      process.env.PLANNER_BACKEND = backend;
      let body;
      const output = '{"action":"idle"}';
      globalThis.fetch = async (_, opts) => {
        body = JSON.parse(opts.body);
        return Response.json(backend === 'gemini'
          ? { ...usage, candidates: [{ content: { parts: [{ text: output }] } }] }
          : { ...usage, choices: [{ message: { content: output } }] });
      };
      const legacy = expected === null;
      const result = await requestSlowPlan(legacy ? 'legacy' : two, event);
      assert.equal(result.backend, 'backup:' + backend);
      assert.equal(getPlannerTelemetry().cachedTokens, expected);
      if (backend === 'gemini') {
        assert.deepEqual(body.systemInstruction, { parts: [{ text: two.systemPrompt }] });
        assert.deepEqual(body.contents, [{ role: 'user', parts: [{ text: two.userPrompt }] }]);
      } else {
        assert.equal(body.messages[0].role, 'system');
        if (!legacy) assert.equal(body.messages[0].content, two.systemPrompt);
        assert.deepEqual(body.messages[1], { role: 'user', content: legacy ? 'legacy' : two.userPrompt });
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  const owner = { username: 'Alice', position: new Vec3(64, 64, 0) };
  let block = 'oak_log';
  const bot = {
    entity: { position: new Vec3(0, 64, 0) }, players: { Alice: { entity: owner } },
    world: { raycast: () => ({ name: block, position: owner.position.offset(0, 1, -2) }) },
    entities: { 1: { name: 'zombie', position: owner.position.offset(3, 0, 0) } },
  };
  const snap = serverActivity => buildWorldSnapshot(bot, { ownerUsername: 'Alice', serverActivity });
  for (const [held, target, activity] of [
    ['diamond_axe', 'oak_log', 'chopping_wood'], ['iron_pickaxe', 'deepslate_iron_ore', 'mining_ore'],
    ['iron_pickaxe', 'stone', 'digging_stone'], ['fishing_rod', 'air', 'fishing'],
    ['bow', 'air', 'fighting'], ['iron_sword', 'air', 'fighting'],
  ]) {
    block = target;
    owner.heldItem = held === 'bow' ? null : { name: held };
    owner.equipment = [{ name: held }];
    const local = snap().ownerActivity;
    assert.equal(local.held, held);
    assert.equal(local.activity, activity);
  }
  owner.heldItem = { name: 'air' };
  owner.position.x = 60;
  assert.equal(snap().ownerActivity.activity, 'exploring');
  owner.position.x = 65;
  assert.equal(snap().ownerActivity, null);
  owner.position.x = 1;
  const remote = { online: true, name: 'Alice', activity: 'building', dimension: 'the_nether', pos: [1,64,0] };
  assert.equal(snap(remote).ownerDist, null);
  assert.deepEqual(snap(remote).ownerActivity, remote);
  const tracker = { proactiveTpaHistory: [] };
  const state = (now, opts) => updateProactiveState(tracker, {
    ownerName: 'Alice', ownerOnline: true, ownerDist: null, proactiveEnabled: true, ...opts,
  }, now);
  assert.equal(state(0).ownerAwayMinutes, 0);
  assert.equal(state(299999).proactiveTpaQuota.allowed, false);
  assert.equal(state(306000).ownerAwayMinutes, 5.1);
  assert.equal(state(306000, { proactiveEnabled: false }).proactiveTpaQuota.allowed, false);
  assert.equal(state(306000, { ownerActivity: { safeGround: false } }).proactiveTpaQuota.allowed, false);
  assert.equal(state(306000).proactiveTpaQuota.allowed, true);
  tracker.proactiveTpaHistory.push(306000);
  assert.deepEqual(state(306000 + 3599999).proactiveTpaQuota, {
    allowed: false, usedLastHour: 1, maxPerHour: 1, cooldownRemainingMin: 0.1, blockedReason: 'hourly_limit',
  });
  assert.equal(state(306000 + 3600000).proactiveTpaQuota.allowed, true);
  assert.equal(state(4000000, { ownerDist: 48 }).ownerAwayMinutes, 0);
  state(4100000, { ownerDist: 49 });
  assert.equal(state(4400000, { ownerOnline: false }).ownerAwayMinutes, 0);

  const java = fs.readFileSync(path.join(PROJECT_ROOT, 'paper_plugin_wand/src/main/java/com/geminicat/wand/GeminiVillageWandPlugin.java'), 'utf8');
  const yaml = fs.readFileSync(path.join(PROJECT_ROOT, 'paper_plugin_wand/src/main/resources/plugin.yml'), 'utf8');
  assert.match(yaml, /  geminicat_player_state:\s+description:.*\s+usage:.*\s+permission: geminicat\.player_state/);
  assert.match(yaml, /permissions:[\s\S]*geminicat\.player_state:\s+default: op/);
  assert.match(java, /"geminicat_player_state"\.equals\(cmdName\)[^}]*sender\.sendMessage\("\[GC_PLAYER_STATE\]"/);
  assert.equal(java.split('[GC_PLAYER_STATE]').length, 2);
  for (const type of ['BlockBreak','BlockPlace','PlayerFish','EntityDamageByEntity','PlayerMove']) {
    assert.match(java, new RegExp('@EventHandler[^\\n]*\\s+public void \\w+\\(' + type + 'Event '));
  }
  for (const field of ['online','name','dimension','biome','pos','hp','food','held','activity','recentBlock','activityAgeSec','safeGround']) {
    assert.ok(java.includes('json.addProperty("' + field + '"') || java.includes('json.add("' + field + '"'), field);
  }
  assert.match(fs.readFileSync(path.join(PROJECT_ROOT, '.env.example'), 'utf8'), /^PROACTIVE_TASK_INTERVAL_MS=240000$/m);
  return { staticPrefix: true, actions: ALLOWED_ACTIONS.size, cacheTelemetry: true, ownerActivity: true, slidingHour: true };
}

async function checkBackupApiProviders() {
  assert.equal(
    resolveOpenAIChatEndpoint('https://api.deepseek.com'),
    'https://api.deepseek.com/chat/completions'
  );
  assert.equal(
    resolveOpenAIChatEndpoint('https://api.deepseek.com/v1/'),
    'https://api.deepseek.com/v1/chat/completions'
  );
  assert.equal(
    resolveOpenAIChatEndpoint('https://open.bigmodel.cn/api/paas/v4/chat/completions'),
    'https://open.bigmodel.cn/api/paas/v4/chat/completions'
  );

  const defaultDefs = getConfiguredBackupProviders({});
  const glmDef = defaultDefs.find((d) => d.id === 'glm');
  const geminiDef = defaultDefs.find((d) => d.id === 'gemini');
  assert.equal(glmDef?.model, 'glm-5.3-flash');
  assert.equal(geminiDef?.model, 'gemini-4-hydrogen');

  let glmReceivedThinkingDisabled = false;
  let glmRetryWithoutThinking = false;
  let geminiReceivedHeaderKey = false;
  let geminiReceivedHydrogen = false;

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk.toString('utf8'); });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch {}

      if (req.url === '/glm-ok/chat/completions' && req.method === 'POST') {
        glmReceivedThinkingDisabled = body?.thinking?.type === 'disabled';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: '{"action":"chat","args":{},"say":"ok","memory":""}' } }],
          })
        );
        return;
      }

      if (req.url === '/glm-fallback/chat/completions' && req.method === 'POST') {
        if (body?.thinking) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Unknown parameter: thinking' } }));
          return;
        }
        glmRetryWithoutThinking = true;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: '{"action":"chat","say":"ok"}' } }] }));
        return;
      }

      if (req.url === '/glm-reasoning-only/chat/completions' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: '', reasoning_content: '{"action":"chat","args":{},"say":"ok","memory":""}' } }],
          })
        );
        return;
      }

      if (req.url === '/custom-direct/chat/completions' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: '{"action":"chat","args":{},"say":"ok","memory":""}' } }],
          })
        );
        return;
      }

      if (req.url === '/models/gemini-4-hydrogen:generateContent' && req.method === 'POST') {
        geminiReceivedHeaderKey = req.headers['x-goog-api-key'] === 'mock-gemini-key';
        geminiReceivedHydrogen = body?.generationConfig?.thinkingConfig?.thinkingLevel === 'low';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { thought: true, text: 'internal thought' },
                    { text: '{"action":"chat","args":{},"say":"ok","memory":""}' },
                  ],
                },
              },
            ],
          })
        );
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    assert.ok(port > 0, 'Mock backup API server failed to bind port');

    const glmOk = await testProviderConnection('glm', {
      apiKey: 'mock-glm-key',
      baseUrl: `http://127.0.0.1:${port}/glm-ok`,
      model: 'glm-5.3-flash',
    });
    assert.equal(glmOk.ok, true);
    assert.equal(glmOk.usedUnsaved, true);
    assert.equal(glmReceivedThinkingDisabled, true);

    const glmFallback = await testProviderConnection('glm', {
      apiKey: 'mock-glm-key',
      baseUrl: `http://127.0.0.1:${port}/glm-fallback`,
      model: 'glm-5.4',
    });
    assert.equal(glmFallback.ok, true);
    assert.equal(glmRetryWithoutThinking, true);

    const reasoningOnly = await testProviderConnection('glm', {
      apiKey: 'mock-glm-key',
      baseUrl: `http://127.0.0.1:${port}/glm-reasoning-only`,
      model: 'glm-5.4',
    });
    assert.equal(reasoningOnly.ok, false);
    assert.match(reasoningOnly.error, /Invalid or empty JSON/);

    const customFullUrl = await testProviderConnection('custom', {
      apiKey: 'mock-custom-key',
      baseUrl: `http://127.0.0.1:${port}/custom-direct/chat/completions`,
      model: 'deepseek-flash',
    });
    assert.equal(customFullUrl.ok, true);

    const geminiRes = await testProviderConnection('gemini', {
      apiKey: 'mock-gemini-key',
      baseUrl: `http://127.0.0.1:${port}`,
      model: 'gemini-4-hydrogen',
    });
    assert.equal(geminiRes.ok, true);
    assert.equal(geminiReceivedHeaderKey, true);
    assert.equal(geminiReceivedHydrogen, true);

    return {
      glmDefaultModel: glmDef.model,
      geminiDefaultModel: geminiDef.model,
      glmThinkingDisabledVerified: glmReceivedThinkingDisabled,
      glmRetryWithoutThinking,
      reasoningOnlyRejected: !reasoningOnly.ok,
      customFullEndpointVerified: customFullUrl.ok,
      geminiHydrogenVerified: geminiReceivedHeaderKey && geminiReceivedHydrogen,
    };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

async function checkLiveMiMoRoundTrip() {
  let OpusScriptCtor;
  try {
    const mod = await import('opusscript');
    OpusScriptCtor = mod?.default || mod;
  } catch {
    OpusScriptCtor = require('opusscript');
  }
  assert.ok(OpusScriptCtor, 'OpusScript unavailable');

  const inputPhrase = '喵呜主人你好';
  const pcm48k = await synthesizeMiaPcm48k(inputPhrase, {
    moodStyle: '甜美俏皮、元气满满的二次元猫娘少女',
  });
  assert.ok(pcm48k instanceof Int16Array && pcm48k.length >= 4800, `TTS PCM too short: ${pcm48k?.length}`);

  const SAMPLE_RATE = 48000;
  const CHANNELS = 1;
  const FRAME_SIZE = 960;
  const appVoip = OpusScriptCtor.Application?.VOIP ?? 2048;
  const encoder = new OpusScriptCtor(SAMPLE_RATE, CHANNELS, appVoip);
  const decoder = new OpusScriptCtor(SAMPLE_RATE, CHANNELS, appVoip);

  const decodedFrames = [];
  let totalDecodedSamples = 0;
  try {
    for (let offset = 0; offset + FRAME_SIZE <= pcm48k.length; offset += FRAME_SIZE) {
      const slice = pcm48k.subarray(offset, offset + FRAME_SIZE);
      const frameBuf = Buffer.from(slice.buffer, slice.byteOffset, FRAME_SIZE * 2);
      const opusPacket = encoder.encode(frameBuf, FRAME_SIZE);
      assert.ok(Buffer.isBuffer(opusPacket) && opusPacket.length > 0, 'Opus encode returned empty packet');
      const pcmOutBuf = decoder.decode(opusPacket);
      assert.ok(pcmOutBuf && pcmOutBuf.length === FRAME_SIZE * 2, 'Opus decode length mismatch');
      const int16Out = new Int16Array(
        pcmOutBuf.buffer,
        pcmOutBuf.byteOffset,
        Math.floor(pcmOutBuf.length / 2)
      );
      decodedFrames.push(new Int16Array(int16Out));
      totalDecodedSamples += int16Out.length;
    }
  } finally {
    try { encoder.delete?.(); } catch {}
    try { decoder.delete?.(); } catch {}
  }

  const roundTripPcm = new Int16Array(totalDecodedSamples);
  let cursor = 0;
  for (const fr of decodedFrames) {
    roundTripPcm.set(fr, cursor);
    cursor += fr.length;
  }

  const asrText = await transcribePcm48k(roundTripPcm, { language: 'zh' });
  assert.ok(typeof asrText === 'string' && asrText.trim().length > 0, 'ASR returned empty text');
  assert.ok(/[\u4e00-\u9fff]/.test(asrText), `ASR expected Chinese text, got: "${asrText}"`);

  return {
    ttsSamples: pcm48k.length,
    opusFrames: decodedFrames.length,
    asrText,
  };
}

function checkCoreSkillOptimizations() {
  // 1. 工具优选：挖矿石优先时运镐，且避开濒临损坏的附魔神镐
  const plainDiamond = { name: 'diamond_pickaxe', enchants: [], maxDurability: 1561, durabilityUsed: 100 };
  const fortuneDiamond = { name: 'diamond_pickaxe', enchants: [{ name: 'fortune', lvl: 3 }], maxDurability: 1561, durabilityUsed: 200 };
  const dyingNetherite = { name: 'netherite_pickaxe', enchants: [{ name: 'efficiency', lvl: 5 }, { name: 'fortune', lvl: 3 }], maxDurability: 2031, durabilityUsed: 2025 };
  const healthyIron = { name: 'iron_pickaxe', enchants: [], maxDurability: 250, durabilityUsed: 10 };

  const pickedOreTool = selectBestToolForBlock([plainDiamond, fortuneDiamond], 'diamond_ore');
  assert.equal(pickedOreTool, fortuneDiamond, 'Expected Fortune pickaxe for diamond_ore');

  const pickedSafeTool = selectBestToolForBlock([dyingNetherite, healthyIron], 'diamond_ore');
  assert.equal(pickedSafeTool, healthyIron, 'Expected healthy iron pickaxe over nearly-broken netherite pickaxe');

  // 1b. 基于 minecraft-data 1.21.11 全方块材质 + 最低采集等级 (harvestTools) 匹配校验
  const mc121 = minecraftData('1.21.11');
  const stonePick = { name: 'stone_pickaxe', enchants: [{ name: 'efficiency', lvl: 5 }], maxDurability: 131, durabilityUsed: 5 };
  const ironPick = { name: 'iron_pickaxe', enchants: [], maxDurability: 250, durabilityUsed: 5 };
  const diamondPick = { name: 'diamond_pickaxe', enchants: [], maxDurability: 1561, durabilityUsed: 5 };
  const ironAxe = { name: 'iron_axe', enchants: [], maxDurability: 250, durabilityUsed: 5 };
  const ironShovel = { name: 'iron_shovel', enchants: [], maxDurability: 250, durabilityUsed: 5 };
  const ironHoe = { name: 'iron_hoe', enchants: [], maxDurability: 250, durabilityUsed: 5 };
  const toolkit = [stonePick, ironPick, ironAxe, ironShovel, ironHoe];

  assert.equal(selectBestToolForBlock([stonePick, ironPick], 'diamond_ore', mc121), ironPick, 'diamond_ore must prefer iron_pickaxe over stone_pickaxe');
  assert.equal(selectBestToolForBlock([ironPick, diamondPick], 'ancient_debris', mc121), diamondPick, 'ancient_debris must prefer diamond_pickaxe over iron_pickaxe');
  for (const pickBlk of ['stone', 'tuff', 'terracotta', 'sandstone', 'netherrack', 'deepslate_iron_ore']) {
    assert.equal(selectBestToolForBlock(toolkit, pickBlk, mc121)?.name?.endsWith('_pickaxe'), true, `Expected pickaxe for ${pickBlk}`);
  }
  for (const axeBlk of ['oak_log', 'crimson_stem', 'oak_planks', 'chest']) {
    assert.equal(selectBestToolForBlock(toolkit, axeBlk, mc121), ironAxe, `Expected axe for ${axeBlk}`);
  }
  for (const shovelBlk of ['dirt', 'grass_block', 'clay', 'mud', 'snow_block', 'sand', 'gravel']) {
    assert.equal(selectBestToolForBlock(toolkit, shovelBlk, mc121), ironShovel, `Expected shovel for ${shovelBlk}`);
  }
  assert.equal(selectBestToolForBlock(toolkit, 'oak_leaves', mc121), ironHoe, 'Expected hoe for oak_leaves');
  assert.equal(selectBestToolForBlock(toolkit, 'short_grass', mc121), null, 'short_grass should not waste shovel durability');
  assert.equal(selectBestToolForBlock(toolkit, 'wheat', mc121), null, 'wheat should not swap tool');

  // 1c. 静态防回归校验：millenaireBuilder.js 中所有 bot.dig() 前均已调用 equipBestToolForBlock
  const builderSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'bot', 'src', 'millenaireBuilder.js'), 'utf-8');
  const builderLines = builderSrc.split(/\r?\n/);
  const digLineIdxs = builderLines
    .map((line, i) => (line.includes('bot.dig(') ? i : -1))
    .filter((i) => i >= 0);
  assert.ok(digLineIdxs.length >= 3, `Expected >=3 bot.dig calls in millenaireBuilder.js, found ${digLineIdxs.length}`);
  for (const idx of digLineIdxs) {
    const windowText = builderLines.slice(Math.max(0, idx - 3), idx + 1).join('\n');
    assert.ok(
      windowText.includes('equipBestToolForBlock'),
      `millenaireBuilder.js line ${idx + 1} calls bot.dig() without equipBestToolForBlock`
    );
  }

  // 2. 钓竿优选：海之眷顾 + 饵钓优先，且避开濒临损坏钓竿
  const plainRod = { name: 'fishing_rod', enchants: [], maxDurability: 64, durabilityUsed: 5 };
  const luckyRod = { name: 'fishing_rod', enchants: [{ name: 'luck_of_the_sea', lvl: 3 }, { name: 'lure', lvl: 2 }], maxDurability: 64, durabilityUsed: 10 };
  const dyingRod = { name: 'fishing_rod', enchants: [{ name: 'luck_of_the_sea', lvl: 3 }], maxDurability: 64, durabilityUsed: 62 };

  assert.equal(choresMod.selectBestFishingRod([plainRod, luckyRod]), luckyRod, 'Expected enchanted fishing rod');
  assert.equal(choresMod.selectBestFishingRod([dyingRod, plainRod]), plainRod, 'Expected healthy rod over dying rod');

  // 3. 宝藏开阔水域评分：5x5 深水中心应显著高于 1x1 浅水坑
  const openWaterBot = {
    blockAt: (p) => {
      if (p.y === 64) return { name: 'air' };
      if (p.y === 63 || p.y === 62) return { name: 'water' };
      return { name: 'dirt' };
    },
  };
  const shallowPuddleBot = {
    blockAt: (p) => {
      if (p.y === 64) return { name: 'air' };
      if (p.y === 63 && p.x === 0 && p.z === 0) return { name: 'water' };
      return { name: 'dirt' };
    },
  };
  const openScore = choresMod.scoreOpenWaterSpot(openWaterBot, new Vec3(0, 63, 0));
  const shallowScore = choresMod.scoreOpenWaterSpot(shallowPuddleBot, new Vec3(0, 63, 0));
  assert.ok(openScore > shallowScore + 50, `Expected open water (${openScore}) >> shallow puddle (${shallowScore})`);

  return { ok: true, openScore, shallowScore };
}

async function checkNetherAndElytraSystems() {
  // 1. 维度识别与防炸床熔断
  assert.equal(getBotDimension({ game: { dimension: 'minecraft:the_nether' } }), 'the_nether');
  assert.equal(getBotDimension({ game: { dimension: 'minecraft:the_end' } }), 'the_end');
  assert.equal(getBotDimension({ game: { dimension: 'minecraft:overworld' } }), 'overworld');

  const netherSleepRes = await sleepMacro({
    game: { dimension: 'minecraft:the_nether' },
    findBlock() {
      throw new Error('sleepMacro must abort before searching beds in the_nether');
    },
  });
  assert.equal(netherSleepRes.ok, false);
  assert.equal(netherSleepRes.reason, 'unsafe_dimension_bed_explosion');

  // 2. 下界保留防猪灵金靴 + 飞行时保留胸甲槽鞘翅
  const equippedLog = [];
  const netherArmorBot = {
    game: { dimension: 'the_nether' },
    inventory: {
      slots: {
        5: null,
        6: { name: 'elytra', maxDurability: 432, durabilityUsed: 20 },
        7: null,
        8: { name: 'golden_boots' },
        45: null,
      },
      items: () => [
        { name: 'diamond_chestplate' },
        { name: 'diamond_boots' },
        { name: 'diamond_helmet' },
      ],
    },
    async equip(item, dest) {
      equippedLog.push({ name: item.name, dest });
      const map = { head: 5, torso: 6, legs: 7, feet: 8, 'off-hand': 45 };
      this.inventory.slots[map[dest]] = item;
    },
  };
  await equipBestArmor(netherArmorBot, { preserveElytra: true, requireGoldInNether: true });
  assert.equal(netherArmorBot.inventory.slots[5]?.name, 'diamond_helmet', 'Should equip helmet');
  assert.equal(netherArmorBot.inventory.slots[6]?.name, 'elytra', 'Must preserve elytra during flight');
  assert.equal(netherArmorBot.inventory.slots[8]?.name, 'golden_boots', 'Must preserve golden_boots in Nether');
  assert.equal(hasGoldArmorEquipped(netherArmorBot), true);

  // 3. 掉岩浆 OP 抗火药水急救
  const chatCmds = [];
  let drankPotion = false;
  const firePotionItem = {
    name: 'potion',
    componentMap: new Map([['potion_contents', { potion: 'minecraft:long_fire_resistance' }]]),
  };
  assert.equal(isFireResistancePotionItem(firePotionItem), true);
  const lavaBot = {
    username: 'GeminiCat',
    entity: { position: new Vec3(0, 40, 0), effects: {}, isInLava: true },
    inventory: {
      slots: [],
      items: () => [firePotionItem],
    },
    chat(msg) {
      chatCmds.push(msg);
    },
    async equip() {},
    async consume() {
      drankPotion = true;
    },
  };
  const fireRes = await ensureFireResistance(lavaBot, { isOpKitEnabled: () => true });
  assert.equal(fireRes.ok, true);
  assert.equal(fireRes.method, 'drank_potion');
  assert.equal(drankPotion, true);
  assert.ok(chatCmds.some((c) => c.includes('/minecraft:effect give GeminiCat minecraft:fire_resistance')));

  // 4. 下界自动穿金靴（背包已有金靴）
  const goldBot = {
    username: 'GeminiCat',
    inventory: {
      slots: [null, null, null, null, null, null, null, null, null],
      items: () => [{ name: 'golden_boots' }],
    },
    async equip(item, dest) {
      if (dest === 'feet') this.inventory.slots[8] = item;
    },
  };
  const goldRes = await ensureNetherGoldArmor(goldBot, { isOpKitEnabled: false });
  assert.equal(goldRes.ok, true);
  assert.equal(goldBot.inventory.slots[8]?.name, 'golden_boots');

  // 5. 鞘翅起飞自检与胸甲 <-> 鞘翅热切换
  const elytraBot = {
    entity: { onGround: true, position: new Vec3(0, 64, 0) },
    username: 'GeminiCat',
    game: { dimension: 'overworld' },
    inventory: {
      slots: {
        5: null,
        6: { name: 'diamond_chestplate' },
        7: null,
        8: null,
        45: null,
      },
      items: () => [
        { name: 'elytra', maxDurability: 432, durabilityUsed: 50 },
        { name: 'firework_rocket', count: 12 },
        { name: 'diamond_chestplate' },
      ],
    },
    async equip(item, dest) {
      if (dest === 'torso') this.inventory.slots[6] = item;
    },
  };
  const audit = preflightElytraAudit(elytraBot);
  assert.equal(audit.ok, true);
  assert.equal(audit.rocketCount, 12);
  assert.equal(audit.elytraDurability, 382);

  const ctrl = createElytraFlightController(elytraBot, { isOpKitEnabled: false });
  assert.equal(ctrl.getStatus().phase, ELYTRA_PHASES.IDLE);
  const swapIn = await ctrl.equipElytraForFlight();
  assert.equal(swapIn.ok, true);
  assert.equal(elytraBot.inventory.slots[6]?.name, 'elytra');
  const swapBack = await ctrl.restoreChestplateAfterLanding();
  assert.equal(swapBack.ok, true);
  assert.equal(elytraBot.inventory.slots[6]?.name, 'diamond_chestplate');

  const { detectImmediateHazard, goHomeMacro, sethomeMacro } = await import('../src/macros.js');
  const falling = {
    entity: { position: new Vec3(0, 88, 0), velocity: { y: -1 }, onGround: false },
    health: 20, blockAt: () => ({ name: 'air' }),
  };
  assert.equal(detectImmediateHazard(falling).kind, 'fall');
  falling.entity.metadata = { 0: 0x80 };
  assert.equal(detectImmediateHazard(falling), null);
  falling.blockAt = () => ({ name: 'lava' });
  assert.equal(detectImmediateHazard(falling).kind, 'lava');

  // 真实 /home 等待循环，分别模拟传送成功、走动、同坐标不同层或维度和服务端拒绝。
  const homePath = path.join(tempRoot, 'home-dimension.json');
  await sethomeMacro({
    entity: { position: new Vec3(1, 65, 1) }, game: { dimension: 'minecraft:overworld' },
    chat: cmd => assert.equal(cmd, '/sethome'),
  }, { baseState: new BaseStateManager(homePath) });
  const home = new BaseStateManager(homePath).getHome();
  assert.equal(home.dimension, 'overworld');
  const verifyHome = async (reason, from, to, dim = 'overworld', saved = home) => {
    const b = Object.assign(new EventEmitter(), {
      entity: { position: from }, game: { dimension: 'minecraft:overworld' },
      chat(cmd) {
        assert.equal(cmd, '/home');
        if (reason === 'home_rejected') this.emit('messagestr', 'cooldown');
        this.game.dimension = dim;
        if (to) this.entity.position = to;
        if (reason === 'forced_move_near_home') this.emit('forcedMove');
      },
    });
    const res = await goHomeMacro(b, { baseState: { getHome: () => saved }, timeoutMs: 1200 });
    assert.equal(res.reason, reason);
    assert.equal(res.ok, ['already_at_home', 'teleported', 'forced_move_near_home', 'dimension_changed'].includes(reason));
    assert.equal(b.listenerCount('forcedMove') + b.listenerCount('respawn') + b.listenerCount('messagestr'), 0);
  };
  const far = new Vec3(50, 65, 0), atHome = new Vec3(1, 65, 1);
  await Promise.all([
    verifyHome('teleported', far, atHome),
    verifyHome('dimension_changed', atHome, atHome, 'the_nether', { ...home, dimension: 'the_nether' }),
    verifyHome('already_at_home', atHome, null),
    verifyHome('forced_move_near_home', atHome, atHome.offset(1, 0, 0)),
    verifyHome('dimension_changed', far, atHome, 'the_nether', { x: 1, y: 65, z: 1 }),
    verifyHome('wrong_dimension', far, atHome, 'the_nether'),
    verifyHome('off_target', far, atHome.offset(0, -40, 0)),
    verifyHome('off_target', far, far.offset(3, 0, 0)),
    verifyHome('no_position_change', far, null),
    verifyHome('home_rejected', atHome, null),
    verifyHome('no_home_set', far, null, 'overworld', null),
  ]);

  const launch = new AbortController();
  const packets = [];
  const interrupted = createElytraFlightController({
    ...elytraBot, entity: { ...elytraBot.entity, id: 1 },
    _client: { write: name => packets.push(name) },
    setControlState(key, value) { if (key === 'jump' && value) launch.abort(); },
  });
  assert.equal((await interrupted.flyTo({ x: 40, z: 20, signal: launch.signal })).reason, 'aborted');
  assert.ok(!packets.includes('entity_action'));

  // 已确认滑翔后才允许推进。换到烟花的过程中取消，不能再点火。
  for (const cancelBoost of [false, true]) {
    const controller = new AbortController();
    const sent = [];
    let ignitions = 0;
    const flyer = {
      ...elytraBot, entity: { ...elytraBot.entity, id: 1, elytraFlying: true },
      _client: { write: (name, data) => sent.push([name, data.actionId]) },
      async equip(item, dest) {
        await elytraBot.equip(item, dest);
        if (cancelBoost && item.name === 'firework_rocket') controller.abort();
      },
      activateItem() { ignitions++; },
    };
    const result = await createElytraFlightController(flyer).flyTo({ x: 1, y: 64, z: 0, signal: controller.signal });
    assert.deepEqual(sent, [['entity_action', 6]]);
    assert.equal(ignitions, cancelBoost ? 0 : 1);
    assert.equal(result.ok, !cancelBoost);
  }

  // 接近目标但仍在空中时，正常飞行、取消和超时都必须保留鞘翅。
  for (const scenario of ['land', 'cancel', 'timeout']) {
    const flying = Object.assign(new EventEmitter(), elytraBot);
    const flight = createElytraFlightController(flying);
    const abort = new AbortController();
    Object.assign(flying.entity, { onGround: false, elytraFlying: true });
    let approaches = 0;
    flying.look = async () => {
      if (flight.getStatus().phase !== ELYTRA_PHASES.LAND) return;
      approaches++;
      if (scenario === 'cancel') abort.abort();
      if (scenario === 'land' && approaches === 2) flying.entity.onGround = true;
    };
    const result = await flight.flyTo({ x: 1, y: 63, z: 0, timeoutMs: scenario === 'timeout' ? 1 : 3000, signal: abort.signal });
    if (scenario === 'land') {
      assert.equal(approaches, 2);
      assert.equal(result.arrived, true);
    } else {
      assert.equal(result.reason, scenario === 'cancel' ? 'aborted' : 'flight_timeout');
      assert.equal(flight.getStatus().isFlying, true);
      flying.emit('physicsTick');
      assert.equal(flying.inventory.slots[6].name, 'elytra');
      flying.entity.onGround = true;
      flying.emit('physicsTick');
      await Promise.resolve();
    }
    assert.equal(flying.listenerCount('physicsTick'), 0);
    assert.equal(flying.inventory.slots[6].name, 'diamond_chestplate');
  }

  return {
    ok: true,
    netherSleepBlocked: true,
    goldAndElytraPreserved: true,
    fireResDrank: drankPotion,
    elytraHotSwapVerified: true,
    landingAndAbortVerified: true,
  };
}

function checkRestCycleAndStability() {
  let fakeNow = 1_700_000_000_000;
  const rc = createRestCycleManager({
    workDurationMs: 60 * 60000,
    restDurationMs: 10 * 60000,
    isEnabled: () => true,
    nowFn: () => fakeNow,
  });

  rc.markSessionOnline();
  assert.equal(rc.isResting(), false);
  assert.equal(rc.shouldTriggerRest({ isFollowing: false }), false);

  // 工作 59 分钟未满 1 小时 -> 不触发
  fakeNow += 59 * 60000;
  assert.equal(rc.shouldTriggerRest({ isFollowing: false }), false);

  // 满 60 分钟，但正在跟随主人 -> 延后不触发
  fakeNow += 1 * 60000;
  assert.equal(rc.shouldTriggerRest({ isFollowing: true }), false);
  assert.equal(rc.shouldTriggerRest({ isGuardMode: true }), false);
  assert.equal(rc.shouldTriggerRest({ isFlying: true }), false);

  // 跟随结束后 -> 立即触发
  assert.equal(rc.shouldTriggerRest({ isFollowing: false }), true);
  assert.equal(rc.beginRestTransition(), true);
  assert.equal(rc.beginRestTransition(), false, 'Transition lock must prevent duplicate triggers');

  const restInfo = rc.enterRest();
  assert.equal(rc.isResting(), true);
  assert.equal(restInfo.restDurationMs, 10 * 60000);
  assert.equal(rc.getRemainingRestMs(), 10 * 60000);

  // 休息 5 分钟时仍在离线休息态
  fakeNow += 5 * 60000;
  assert.equal(rc.isResting(), true);
  assert.equal(rc.getRemainingRestMs(), 5 * 60000);

  // 满 10 分钟后休息结束，重新上线并重置工作计时
  fakeNow += 5 * 60000;
  assert.equal(rc.isResting(), false);
  rc.finishRest();
  assert.equal(rc.getWorkedMs(), 0);
  assert.equal(rc.getStatus().completedRestCount, 1);
  assert.ok(DEFAULT_REST_REMINDER_MESSAGE.includes('喝点水'));

  return { ok: true, completedRestCount: rc.getStatus().completedRestCount };
}

function checkEmoteAndCpmAssets() {
  assert.equal(matchSkinChange('猫猫，换上冬日红斗篷吧'), 'winter_cloak');
  assert.equal(matchSkinChange('换装 winter_cloak'), 'winter_cloak');
  assert.equal(matchSkinChange('换回原版皮肤'), 'vanilla');
  assert.equal(matchSkinChange('换上红斗篷好看吗'), undefined);
  assert.equal(matchSkinChange('换成钻石镐'), undefined);
  const requiredEmotes = [
    'happy', 'starry', 'shy', 'sing', 'question', 'beg',
    'offer', 'offer_food', 'clean_ears', 'cry', 'angry', 'illness', 'sleepy',
    'fed_happy', 'request_pet', 'request_hug', 'complain', 'peek',
  ];
  for (const id of requiredEmotes) {
    assert.ok(EMOTE_PRESETS[id], `Missing EMOTE_PRESETS entry: ${id}`);
  }
  const cpmDir = path.join(PROJECT_ROOT, 'assets', 'cpm');
  for (const fname of [
    'gemini_cat_cpm_texture.png',
    'gemini_cat_model.cpmproject',
    'gemini_cat_cpm_preview.png',
    'gemini_cat_model.b64',
    'gemini_cat_starry_dress.cpmproject',
    'gemini_cat_starry_dress_preview.png',
    'gemini_cat_starry_dress.b64',
    'gemini_cat_winter_cloak.b64',
    'gemini_cat_winter_cloak_texture.png',
    'gemini_cat_winter_cloak.cpmproject',
    'gemini_cat_winter_cloak_preview.png',
    'README.md',
  ]) {
    const full = path.join(cpmDir, fname);
    assert.ok(fs.existsSync(full) && fs.statSync(full).size > 200, `Missing CPM asset: ${fname}`);
  }
  const readVarInt = (buf, offset) => {
    let v = 0;
    let shift = 0;
    let pos = offset;
    while (true) {
      const b = buf[pos++];
      v |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return [v, pos];
      shift += 7;
    }
  };
  const skins = ['gemini_cat_model.b64', 'gemini_cat_starry_dress.b64', 'gemini_cat_winter_cloak.b64'];
  for (const b64File of skins) {
    const raw = Buffer.from(fs.readFileSync(path.join(cpmDir, b64File), 'utf-8').trim(), 'base64');
    assert.equal(raw[0], 0x53, `${b64File} must start with CPM magic byte 0x53 ('S')`);
    assert.ok(raw.length > 5000 && raw.length < 200000, `${b64File} unexpected decoded size: ${raw.length}`);
    // Must end with END block (0x00 0x00) followed by 4-byte ChecksumOutputStream trailer (prevents client EOFException)
    assert.equal(raw[raw.length - 6], 0x00, `${b64File} missing END type byte before 4-byte CPM checksum`);
    assert.equal(raw[raw.length - 5], 0x00, `${b64File} missing END length byte before 4-byte CPM checksum`);
    let sum = 0;
    for (let i = 1; i < raw.length - 4; i++) sum = (sum + raw[i]) & 0xffff;
    assert.equal(raw.readUInt16BE(raw.length - 4), sum, `${b64File} checksum high mismatch`);
    assert.equal(raw.readUInt16BE(raw.length - 2), sum, `${b64File} checksum low mismatch`);

    // Parse Block 23 (ANIMATION_NEW) to guard against vanilla-arm Vis leaks and offer_food non-looping regressions
    let pos = 1;
    let b23 = null;
    while (pos < raw.length - 4) {
      const bt = raw[pos++];
      const [ln, nextPos] = readVarInt(raw, pos);
      const payload = raw.subarray(nextPos, nextPos + ln);
      pos = nextPos + ln;
      if (bt === 0 && ln === 0) break;
      if (bt === 23) b23 = payload;
    }
    assert.ok(b23, `${b64File} missing Block 23 (ANIMATION_NEW)`);
    let p2 = 0;
    let curAnim = -1;
    let curCids = [];
    const triggers = [];
    const vanillaVis = [];
    let offerArmRot = 0;
    while (p2 < b23.length) {
      const t = b23[p2++];
      const [ln, nextP2] = readVarInt(b23, p2);
      const pl = b23.subarray(nextP2, nextP2 + ln);
      p2 = nextP2 + ln;
      if (t === 0 && ln === 0) break;
      if (t === 4) {
        triggers.push([pl[0], pl[1], pl[2]]);
      } else if (t === 1) {
        [curAnim] = readVarInt(pl, 0);
        curCids = [];
      } else if (t === 9) {
        let [cnt, q] = readVarInt(pl, 0);
        q += 2;
        curCids = [];
        for (let i = 0; i < cnt; i++) {
          const [cid, nq] = readVarInt(pl, q);
          curCids.push(cid);
          q = nq;
        }
      } else if (t === 8) {
        let [nf, q] = readVarInt(pl, 0);
        let [nc, q2] = readVarInt(pl, q);
        q = q2;
        const nb = Math.ceil(nf / 8);
        for (let i = 0; i < nc; i++) {
          const [code, nq] = readVarInt(pl, q);
          q = nq + nb;
          const cid = curCids[Math.floor(code / 13)];
          if (cid < 10) vanillaVis.push([curAnim, cid]);
        }
      } else if (t === 7) {
        let [nf, q] = readVarInt(pl, 1);
        let [nc, q2] = readVarInt(pl, q);
        q = q2;
        for (let i = 0; i < nc; i++) {
          const [code, nq] = readVarInt(pl, q);
          q = nq;
          for (let f = 0; f < nf; f++) {
            while (pl[q] & 0x80) q++;
            q++;
          }
          const cid = curCids[Math.floor(code / 13)];
          const field = code % 13;
          if (curAnim === 1 && (cid === 2 || cid === 3) && (field === 3 || field === 4 || field === 5)) {
            offerArmRot++;
          }
        }
      }
    }
    assert.equal(triggers.length, 18, `${b64File} expected 18 gesture triggers`);
    assert.deepEqual(triggers[0], [2, 2, 1], `${b64File} offer_food trigger must set LOOPING flag (0x02)`);
    assert.deepEqual(vanillaVis, [], `${b64File} must never emit Vis channels for hidden vanilla root limbs`);
    assert.equal(offerArmRot, 6, `${b64File} offer_food must keep all 6 vanilla arm rotation channels`);
    for (const id of requiredEmotes) {
      // CPM 将这些 ASCII ID 编码为长度前缀字符串，避免 offer 误匹配 offer_food。
      const encoded = Buffer.concat([Buffer.from([id.length]), Buffer.from(id)]);
      assert.ok(b23.includes(encoded), b64File + ' missing CPM gesture ' + id);
    }
  }
  // Regression guard: ensure /maid/interaction triggerEmote is wired on sessionApi
  const indexSrc = fs.readFileSync(path.join(BOT_ROOT, 'src', 'index.js'), 'utf-8');
  assert.ok(indexSrc.includes('triggerEmote:'), 'sessionApi must expose triggerEmote for /maid/interaction');
  return { ok: true, emotesCount: requiredEmotes.length, b64SkinsVerified: skins.length };
}

// 在隔离进程中启动真实 /control，替换游戏连接和耗时的采集动作。
async function continuousWorkProbe() {
  const { default: assert } = await import('node:assert/strict');
  const { default: http } = await import('node:http');
  const { registerHooks } = await import('node:module');
  const { EventEmitter } = await import('node:events');
  const { default: mineflayer } = await import('mineflayer');
  const { Vec3 } = await import('vec3');
  const socket = http.createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  process.env.BOT_CONTROL_PORT = String(port);
  const bot = Object.assign(new EventEmitter(), {
    username: 'GeminiCat', _client: new EventEmitter(), entity: {}, players: { Alice: { username: 'Alice' } },
    loadPlugin() {}, chat() {}, inventory: { items: () => [] },
    autoEat: { setOpts(opts) { this.opts = { ...this.opts, ...opts }; }, enableAuto() {} },
  });
  mineflayer.createBot = () => bot;
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const chats = [];
  bot.chat = msg => {
    chats.push(msg);
    if (msg.startsWith('/millfood Bob ')) bot.emit('messagestr', '[千年美食] 已发放 牛肚 x2 给 Bob。');
  };
  bot.players.Bob = { username: 'Bob', entity: { position: new Vec3(7, 63, 5) } };
  bot.entity.position = new Vec3(0, 64, 0);
  bot.game = { dimension: 'minecraft:the_nether' };
  bot.stock = [{ name: 'oak_log', count: 64 }, { name: 'cobblestone', count: 64 }, { name: 'cod', count: 64 }];
  bot.inventory.items = () => bot.stock;
  bot.inventory.emptySlotCount = () => bot.full ? 0 : 10;
  bot.timers = new Map();
  // 让初始化停在首次换装，以免加载规划器和定时家务。
  registerHooks({
    load(url, context, next) {
      if (url.endsWith('/src/voiceChatClient.js')) {
        const original = next(url, context);
        // 两路交错的合成 PCM 帧，不接入麦克风或外部语音服务。
        const source = String(original.source)
          .replace('const COMPATIBILITY_VERSION', `
            OpusScriptCtor = class {
              decode([level]) {
                const pcm = new Int16Array(960);
                for (let i = 0; i < pcm.length; i++) {
                  pcm[i] = level === 255 ? (i % 2 ? 2000 : -2000) : level * 100 * Math.sin(i * Math.PI / 80);
                }
                return Buffer.from(pcm.buffer);
              }
            };
            const COMPATIBILITY_VERSION`)
          .replace('    getSessionEpoch:', '    handlePlayerSound, getSessionEpoch:');
        return { ...original, source };
      }
      if (url.endsWith('/src/index.js')) {
        const original = next(url, context);
        const source = String(original.source)
          .replace('activeSessionApi = sessionApi;', `
            activeSessionApi = sessionApi;
            bot.probe = { sessionApi, reviewTask, dispatchPlayerCommand, executeSingleStep, dispatchPlannerDecision,
              executeLocalIntent, resumeAfterRetreat, getEpoch: () => cancelEpoch, getRecovery: () => deathRecoveryPromise,
              simulateDawn: () => { buildPauseReason = 'night'; nightHomeStandby = true; return exitNightHomeStandby('dawn'); },
              queryOwnerActivityFromServer, tracker, runtimeConfig, rescheduleProactiveTimers, worldSnapshot,
              getWork: () => continuousWork, setNether: stub => netherSurvival = stub,
              structuredMemory, baseState, featureFlags, supported: SUPPORTED_QUICK_INTENTS };
            bodyLanguage = { trigger: id => bot.lastEmote = id };
            millenaireBuilder = { getStatus: () => bot.build || { buildings: [] } };
            foodGifter = attachFoodGifter(bot, { getOwnerName: () => 'Alice' });
          `)
          .replace('function scheduleSessionTimeout(fn, delayMs) {',
            'function scheduleSessionTimeout(fn, delayMs) { bot.timers.set(delayMs, fn); return;');
        return { ...original, source };
      }
      if (url.endsWith('/src/macros.js') || url.endsWith('/src/chores.js')) {
        const actions = url.endsWith('macros.js')
          ? 'export const fleeMacro = () => {}, mineMacro = work, equipBestArmor = (bot, opts) => opts?.signal ? Promise.resolve() : new Promise(() => {}), goHomeMacro = async () => ({ok:true}), goBackMacro = async bot => { bot.chat("/back"); return {ok:true}; }, ' +
            'followMacro = (bot, player) => Boolean(bot.followed = player), ' +
            'depositMacro = async bot => { bot.stock = []; bot.full = false; return {ok:true, deposited:5}; };'
          : 'export const runFishingChore = work;';
        return { format: 'module', shortCircuit: true, source:
          'export * from "' + url + '?real";' +
          'function work(bot, args) { bot.workArgs = args; bot.signal = args.signal; return new Promise(resolve => { bot.finish = resolve; }); }' + actions };
      }
      return next(url, context);
    },
  });
  await import('./src/index.js');
  await new Promise(resolve => setImmediate(resolve));
  bot.emit('spawn');
  // auto-eat 的两个阈值任一命中都会触发。只在确实吃不下时屏蔽低血量触发。
  for (const [food, minHealth] of [[20, 0], [19, 15], [15, 15], [20, 0]]) {
    bot.food = food;
    bot.emit('health');
    assert.equal(bot.autoEat.opts.minHealth, minHealth);
    assert.equal(bot.autoEat.opts.minHunger, 16);
  }
  delete bot.food;
  // 真实 index.js 的受伤监听器。顺劈动物、自己被误伤和无来源伤害不能给和平铁傀儡拉仇恨。
  {
    const { isNeutralMobProvoked } = await import('./src/macros.js');
    const owner = { username: 'Alice', position: new Vec3(1,64,0) };
    const golem = { name: 'iron_golem', position: new Vec3(1,64,1) };
    bot.players.Alice.entity = owner;
    bot.entities = { 1: golem };
    bot.emit('entityHurt', { name: 'cow' }, golem);
    bot.emit('entityHurt', bot.entity, owner);
    bot.emit('entityHurt', owner);
    assert.equal(isNeutralMobProvoked(golem), false);
    bot.emit('entityHurt', owner, golem);
    assert.equal(isNeutralMobProvoked(golem), true);
    delete bot.entities;
    delete bot.players.Alice.entity;
  }
  const base = 'http://127.0.0.1:' + port;
  async function control(command) {
    const res = await fetch(base + '/control', {
      method: 'POST', body: JSON.stringify({ action: 'quick_cmd', command }), signal: AbortSignal.timeout(2000),
    });
    const body = await res.json();
    assert.equal(body.ok, true, JSON.stringify(body));
    return body;
  }
  for (const [intent, mode, stop] of [['mine_wood', 'tree', 'stop_action'], ['mine_ore', 'mine', 'go_home'], ['start_fishing', 'fish', null]]) {
    const response = await control(intent);
    assert.match(response.message, /已开始/);
    assert.equal(response.state.isBusy, true);
    assert.equal(response.state.continuousWork.mode, mode);
    assert.equal(bot.signal.aborted, false);
    assert.equal(response.state.continuousWork.currentCount, 0, 'old inventory is not new harvest');
    if (mode === 'mine') {
      bot.probe.baseState.setHome(bot.entity.position);
      bot.stock.push({ name: 'raw_iron', count: 3 });
      bot.stock.find(item => item.name === 'cobblestone').count += 2;
      bot.full = true;
      bot.finish({ ok: true, mined: 5 });
      const deadline = Date.now() + 2000;
      while (bot.full && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(bot.full, false);
      bot.stock.push({ name: 'raw_iron', count: 1 });
      bot.finish({ ok: true, mined: 1 });
      await tick();
      const work = bot.probe.sessionApi.getState().continuousWork;
      assert.deepEqual([work.currentCount, work.oreCount, work.stoneCount], [6, 4, 2]);
      const help = await bot.probe.dispatchPlayerCommand({ username: 'Bob', message: '跟我来' });
      assert.equal(help.reason, 'busy');
      assert.match(chats.at(-1), /挖矿.*矿物 4.*石材 2/);
      bot.emit('playerJoined', bot.players.Alice);
      await bot.timers.get(2500)();
      assert.match(chats.at(-1), /欢迎.*挖矿.*6\/64/);
      assert.equal(bot.signal.aborted, false);
    }
    if (stop) {
      const stopped = await control(stop);
      assert.equal(bot.signal.aborted, true);
      assert.equal(stopped.state.continuousWork, null);
      assert.match(stopped.state.recentOutcomes.at(-1).summary, /中断/);
    }
    bot.finish({ ok: false, reason: 'no_water' });
    await new Promise(resolve => setImmediate(resolve));
  }
  const state = await (await fetch(base + '/state')).json();
  assert.equal(state.isBusy, false);
  assert.equal(state.continuousWork, null);
  assert.match(state.recentOutcomes.at(-1).summary, /结束.*钓鱼/);

  const { sessionApi, dispatchPlayerCommand, executeSingleStep, dispatchPlannerDecision,
    structuredMemory, featureFlags, supported } = bot.probe;
  const say = message => dispatchPlayerCommand({ username: 'Bob', message, source: 'voice', dist: 3 });
  const { EMOTE_PRESETS } = await import('./src/bodyLanguage.js');
  for (const id of Object.keys(EMOTE_PRESETS)) {
    assert.ok(supported.has(id === 'offer_food' ? 'gift_food' : 'emote_' + id));
  }
  for (const [word, id] of [['抱抱', 'request_hug'], ['摸摸', 'request_pet'], ['探头', 'peek'], ['哼唧', 'complain']]) {
    assert.equal((await say(word)).intent, 'emote_' + id);
    assert.equal(bot.lastEmote, id);
  }
  assert.equal((await say('状态')).ok, true);
  assert.match(chats.at(-1), /HP/);
  await say('记住这里叫传送门');
  const step = (action, args) => executeSingleStep({ action, args }, 'Bob', { sender: 'Bob' });
  await step('mark_landmark', { name: '手动', pos: { x: 50, y: 64, z: 10 } });
  await dispatchPlannerDecision({ action: 'memory', landmark: { name: '规划', pos: { x: 80, y: 66, z: 10 } } }, { sender: 'Bob' });
  for (const name of ['传送门', '手动', '规划']) {
    assert.equal(structuredMemory.findLandmark(name, 'nether').dimension, 'the_nether');
  }
  structuredMemory.addLandmark('传送门', { x: 100, y: 64, z: 36 });
  assert.equal(structuredMemory.findLandmark('传送门', 'the_nether').x, 7);
  assert.equal(structuredMemory.findLandmark('传送门', 'overworld').x, 100);
  bot.game.dimension = 'overworld';
  for (const action of ['goto', 'fly_to']) {
    assert.equal((await step(action, { landmark: '规划', x: 80, z: 10 })).reason, 'landmark_other_dimension');
    assert.match(chats.at(-1), /下界/);
  }

  const join = async distance => {
    bot.players.Alice.entity = { position: new Vec3(distance, 64, 0) };
    bot.emit('playerJoined', bot.players.Alice);
    await bot.timers.get(2500)();
  };
  featureFlags.autoTpOnJoin = false;
  await join(40);
  featureFlags.autoTpOnJoin = true;
  await join(4);
  bot.build = { building: true, activeJob: { name: '小屋', placed: 2, total: 10 }, buildings: [] };
  await join(40);
  assert.match(chats.at(-1), /小屋.*2\/10/);
  assert.ok(!chats.includes('/tpa Alice'));
  assert.equal((await say('砍树')).reason, 'busy');
  await say('给牛肚');
  await sessionApi.handleWandAction({ action: 'gift_food', dish: 'tripes', player: 'Bob' });
  await dispatchPlannerDecision({ action: 'gift_food', args: { dish: 'tripes', player: 'Alice' } }, { sender: 'Bob' });
  assert.equal(chats.filter(msg => msg.startsWith('/millfood Bob ')).length, 3);
  bot.build = null;
  await bot.timers.get(5000)();
  assert.equal(chats.at(-1), '/tpa Alice');
  await dispatchPlayerCommand({ username: 'Bob', intent: 'follow_player' });
  assert.equal(bot.followed, 'Bob');
  const before = chats.length;
  await dispatchPlannerDecision({ action: 'follow', say: '重复跟随' }, { sender: 'BOB' });
  assert.equal(chats.length, before);
  const other = message => dispatchPlayerCommand({ username: 'Carol', message, source: 'voice' });
  assert.equal((await other('跟我来')).reason, 'busy');
  assert.equal((await other('挖矿')).reason, 'busy');
  assert.equal(chats.length, before + 1);
  assert.match(chats.at(-1), /正在跟着 Bob/);
  await dispatchPlayerCommand({ username: 'Alice', message: '过来', source: 'voice' });
  assert.doesNotMatch(chats.at(-1), /正在跟着/);
  await say('停下');
  await dispatchPlannerDecision({ action: 'follow' }, { sender: 'Alice' });
  assert.equal(bot.followed, 'Alice');

  const { attachVoiceChatClient, resolveVoiceSpeaker } = await import('./src/voiceChatClient.js');
  const heard = [];
  let followResult;
  let asrCalls = 0;
  let reply = '';
  const voice = attachVoiceChatClient({ ...bot, _client: null }, {
    getHearDistance: () => 10, transcribeFn: async frames => {
      asrCalls++;
      return reply || '抱抱' + frames.length;
    },
    isPriorityTranscript: text => text === '停',
    onTranscript: async (speaker, text) => {
      heard.push([speaker, text]);
      if (text === '跟我来') {
        followResult = await dispatchPlayerCommand({ username: speaker, message: text, source: 'voice' });
      }
    },
  });
  function frame(id, level) {
    const end = level === undefined;
    const packet = Buffer.alloc(end ? 46 : 47);
    packet.fill(id, 16, 32);
    packet[32] = end ? 0 : 1;
    if (!end) packet[33] = level;
    voice.handlePlayerSound(packet);
  }
  const tone = i => i % 8 < 4 ? 14 : 28;
  async function speak(id, level = tone, count = 20) {
    for (let i = 0; i < count; i++) frame(id, level(i));
    frame(id);
    await tick();
  }
  try {
    bot.players.Alice.uuid = '01010101-0101-0101-0101-010101010101';
    bot.players.Bob.uuid = '02'.repeat(16);
    bot.players.GeminiCat = { username: 'GeminiCat', uuid: '03'.repeat(16) };
    assert.equal(resolveVoiceSpeaker(bot, '01'.repeat(16)), bot.players.Alice);
    assert.equal(resolveVoiceSpeaker(bot, '04'.repeat(16)), null);
    await speak(1); // 40 格外
    bot.players.Alice.entity.position = new Vec3(1, 64, 0);
    await speak(4); // 多人时无匹配
    await speak(1, () => 2); // 低能量
    await speak(1, () => 255); // 高频噪声
    await speak(1, () => 20, 40); // 稳态底噪
    await speak(1, tone, 8); // 160 ms 短脉冲
    await speak(1, i => i % 12 < 4 ? (i % 2 ? 14 : 28) : 0, 36); // 有效占比过低
    await speak(1, i => i % 2 === 0 ? tone(i) : 0, 32); // 密集按键
    assert.equal(asrCalls, 0);
    for (let i = 0; i < 20; i++) {
      frame(1, tone(i));
      frame(2, tone(i));
    }
    frame(2);
    frame(1);
    await tick();
    assert.deepEqual(heard, [['Bob', '抱抱19200'], ['Alice', '抱抱19200']]);
    delete bot.players.Bob;
    assert.equal(resolveVoiceSpeaker(bot, '04'.repeat(16)), bot.players.Alice);
    assert.equal(resolveVoiceSpeaker(bot, '03'.repeat(16)), null);
    const chatCount = chats.length;
    reply = '跟我来';
    await speak(4, tone, 12); // 240 ms 短口令
    reply = '跟我来！';
    await speak(1);
    reply = '[雨声]';
    await speak(1);
    assert.deepEqual(heard.slice(2), [['Alice', '跟我来']]);
    assert.equal(followResult.result?.alreadyFollowing, true);
    await dispatchPlannerDecision({ action: 'follow', say: '重复跟随' }, { sender: 'Alice' });
    assert.equal(chats.length, chatCount);
    assert.equal(bot.followed, 'Alice');
    reply = '停';
    for (let i = 0; i < 36; i++) frame(1, i < 20 ? tone(i) : 0); // 无结束包，靠静音断句
    await tick();
    assert.deepEqual(heard.at(-1), ['Alice', '停']);
  } finally {
    voice.stop();
  }

  // Issue #109：以假时钟驱动真实巡检、规划、执行，模拟 Paper 私信和跨维度 tpauto。
  const { queryOwnerActivityFromServer, tracker, runtimeConfig, rescheduleProactiveTimers,
    worldSnapshot, getWork, setNether } = bot.probe;
  const listeners = bot.listenerCount('messagestr');
  bot.chat = () => bot.emit('messagestr', '[GC_PLAYER_STATE]{bad json', 'system');
  assert.equal(await queryOwnerActivityFromServer(bot, 'Alice'), null);
  bot.chat = () => {};
  assert.equal(await queryOwnerActivityFromServer(bot, 'Alice'), null);
  assert.equal(bot.listenerCount('messagestr'), listeners);
  const stateReply = { online: true, name: 'Alice', dimension: 'overworld', activity: 'chopping_wood',
    pos: [1, 64, 0], held: 'iron_axe', safeGround: true };
  const actions = [];
  bot.chat = msg => {
    if (msg === '/geminicat_player_state Alice') {
      bot.emit('messagestr', '[GC_PLAYER_STATE]{"name":"Bob","online":false}', 'system');
      bot.emit('messagestr', '[GC_PLAYER_STATE]' + JSON.stringify(stateReply), 'system');
    } else if (msg.startsWith('/tpa ')) {
      actions.push(msg);
      setImmediate(() => {
        bot.game.dimension = 'the_nether';
        bot.players.Alice.entity = { position: new Vec3(3,64,0) };
      });
    }
  };
  assert.deepEqual(await queryOwnerActivityFromServer(bot, 'Alice'), stateReply);
  assert.equal(bot.listenerCount('messagestr'), listeners);
  assert.equal(runtimeConfig.proactiveIntervalMs, 240000);
  const timers = new Map();
  const schedule = () => {
    const original = globalThis.setInterval;
    globalThis.setInterval = (fn, ms) => { timers.set(ms, fn); };
    try { rescheduleProactiveTimers(); } finally { globalThis.setInterval = original; }
  };
  let now = Date.now();
  Date.now = () => now;
  process.env.PLANNER_BACKEND = 'deepseek';
  process.env.DEEPSEEK_API_KEY = 'fixture';
  const calls = [];
  globalThis.fetch = async (_, opts) => {
    calls.push(JSON.parse(opts.body));
    const content = JSON.stringify({ steps: [{ action: 'mine', args: { target: 'log', count: 64, maxDistance: 180 } }] });
    return Response.json({ choices: [{ message: { content } }] });
  };
  bot.pathfinder = { isMoving: () => true, setGoal() {} };
  await step('follow', { player: 'Alice' });
  bot.followed = null;
  schedule();
  assert.ok(timers.has(900000));
  now += 180000;
  await timers.get(60000)();
  assert.equal(calls.length, 0);
  now += 60000;
  await timers.get(60000)();
  assert.equal(calls.length, 1);
  assert.match(calls[0].messages[1].content, /"activity":"chopping_wood"/);
  assert.equal(bot.workArgs.count, 16);
  assert.equal(bot.workArgs.maxDistance, 28);
  bot.finish({ ok: true, mined: 16 });
  await tick();
  assert.equal(bot.followed, 'Alice');
  assert.equal(getWork()?.mode, 'follow');
  runtimeConfig.proactiveIntervalMs = 60000;
  schedule();
  now += 60000;
  await timers.get(60000)();
  assert.equal(calls.length, 2);
  bot.players.Alice.entity.position.x = 33;
  bot.emit('entityMoved', bot.players.Alice.entity);
  assert.ok(bot.signal.aborted);
  bot.finish({ ok: false });
  await tick();
  assert.equal(getWork()?.mode, 'follow');

  setNether({
    ensureGoldArmor: async () => { actions.push('gold'); return { ok: true }; },
    ensureFireResistance: async () => { actions.push('fire'); return { ok: true }; },
  });
  delete bot.players.Alice.entity;
  stateReply.dimension = 'the_nether';
  stateReply.safeGround = false;
  const visit = { steps: [{ action: 'nether_prepare' }, { action: 'tpa', args: { player: 'Bob' } }, { action: 'follow' }] };
  const patrol = { type: 'proactive_idle_tick', ownerActivity: stateReply };
  worldSnapshot();
  now += 299999;
  await dispatchPlannerDecision(visit, patrol);
  now++;
  await dispatchPlannerDecision(visit, patrol);
  assert.deepEqual(actions, []);
  stateReply.safeGround = true;
  setNether({
    ensureGoldArmor: async () => ({ ok: false, reason: 'no_gold_armor' }),
    ensureFireResistance: async () => ({ ok: false, reason: 'no_fire_resistance_potion' }),
  });
  const preparationMessages = [];
  const visitChat = bot.chat;
  bot.chat = line => preparationMessages.push(line);
  const prepare = () => executeSingleStep({ action: 'nether_prepare' }, 'Alice', { type: 'chat' });
  assert.equal((await prepare()).ok, false);
  setNether({
    ensureGoldArmor: async () => ({ ok: true, pendingEquip: true }),
    ensureFireResistance: async () => ({ ok: true }),
  });
  assert.equal((await prepare()).ok, false);
  assert.match(preparationMessages.at(-1), /^金甲还没准备好/);
  setNether({
    ensureGoldArmor: async () => ({ ok: true }),
    ensureFireResistance: async () => ({ ok: false }),
  });
  assert.equal((await prepare()).ok, false);
  assert.match(preparationMessages.at(-1), /^抗火还没准备好/);
  bot.chat = visitChat;
  await dispatchPlannerDecision(visit, patrol);
  assert.deepEqual(actions, [], 'failed preparation must not spend a visit or teleport');
  assert.deepEqual(tracker.proactiveTpaHistory, []);
  setNether({
    ensureGoldArmor: async () => { actions.push('gold'); return { ok: true }; },
    ensureFireResistance: async () => { actions.push('fire'); return { ok: true }; },
  });
  bot.followed = null;
  await dispatchPlannerDecision(visit, patrol);
  assert.deepEqual(actions, ['gold', 'fire', '/tpa Alice']);
  assert.equal(bot.followed, 'Alice');
  assert.deepEqual(tracker.proactiveTpaHistory, [now]);
  delete bot.players.Alice.entity;
  stateReply.pos = [500, 64, 0];
  worldSnapshot();
  now += 300000;
  await dispatchPlannerDecision(visit, patrol);
  assert.equal(actions.length, 3);
  await step('tpa', { player: 'Bob' });
  assert.equal(actions.at(-1), '/tpa Bob');
  assert.equal(tracker.proactiveTpaHistory.length, 1);

  // #113: exercise real scheduling with deferred macros, a chat-only model and controlled timers.
  const { executeLocalIntent: act, getEpoch, simulateDawn, getRecovery } = bot.probe;
  const playerEvent = { type: 'chat', sender: 'Alice' };
  await tick(); // Drain the prior manual /tpa simulation before resetting the dimension.
  await act('stop_action', 'Alice');
  bot.game.dimension = stateReply.dimension = 'overworld';
  bot.health = 20;
  bot.time = { isDay: true, timeOfDay: 1000 };
  bot.build = null;
  // #117 真实巡检与解析器，控制模型输出和时间，不靠等待四分钟碰运气。
  {
    const { parsePlannerOutput } = await import('./src/plannerBridge.js');
    const parse = obj => parsePlannerOutput(JSON.stringify(obj));
    const five = parse({ steps: Array.from({ length: 6 }, () => ({ action: 'store' })), skipNextPlanning: 'true' });
    assert.equal(five.steps.length, 5);
    assert.equal(five.skipNextPlanning, false);
    const saved = bot.chat, moving = bot.pathfinder.isMoving;
    const messages = [], requests = [];
    bot.pathfinder.isMoving = () => false;
    bot.chat = line => { if (!line.startsWith('/')) messages.push(line); saved(line); };
    let output, release;
    globalThis.fetch = async (_, opts) => {
      requests.push(JSON.parse(opts.body).messages);
      if (output === 'delay') await new Promise(resolve => { release = resolve; });
      return Response.json({ choices: [{ message: { content: JSON.stringify(output) } }] });
    };
    runtimeConfig.proactiveIntervalMs = 240000;
    schedule();
    async function advance(minutes, decision) {
      now += minutes * 60000;
      output = decision;
      await timers.get(60000)();
      await tick();
    }
    const swap = { planMode: 'replace', priority: 0.8, action: 'store', say: '不应重复发送',
      switchSay: '护卫先歇一会儿，我想去理理箱子喵～' };
    await act('toggle_guard', 'Alice');
    await advance(4, { planMode: 'continue', skipNextPlanning: true });
    assert.match(requests[0][1].content, /"weight":0.8/);
    await advance(1, swap);
    await advance(3, swap);
    assert.equal(requests.length, 1, 'skip only the due patrol');
    await advance(4, swap);
    assert.equal(requests.length, 2);
    assert.equal(getWork().mode, 'guard', 'equal priority keeps the guard');
    for (const priority of [undefined, '0.9', 1.1]) await advance(4, { ...swap, priority });
    await advance(4, { ...swap, action: 'build', priority: 1 });
    await advance(4, { ...swap, action: 'goto', priority: 1 });
    await advance(4, { ...swap, action: 'craft', priority: 1 });
    await advance(4, { ...swap, action: 'stop', priority: 1 });
    assert.equal(getWork().mode, 'guard');
    assert.ok(!messages.includes(swap.switchSay));
    await advance(4, { ...swap, priority: 0.81 });
    assert.equal(getWork(), null);
    assert.equal(messages.filter(x => x === swap.switchSay).length, 1);
    assert.ok(!messages.includes(swap.say));
    await act('follow_player', 'Alice');
    await advance(4, { ...swap, priority: 0.8 });
    assert.equal(getWork().mode, 'follow', 'follow weight is 0.8, equal priority keeps follow');
    await advance(4, { ...swap, priority: 0.81, switchSay: '' });
    assert.equal(getWork(), null, 'priority > 0.8 replaces follow');
    assert.match(messages.at(-1), /先不跟着你跑啦/);

    // 玩家新指令（规划或快捷指令）可直接打断 follow，不再要求先喊「停下」
    await act('follow_player', 'Alice');
    assert.equal(getWork().mode, 'follow');
    const craftDuringFollow = await dispatchPlannerDecision(
      { goal: '帮主人做制箭台', steps: [{ action: 'store', args: { radius: 24 } }], say: '马上帮你做喵~' },
      playerEvent
    );
    assert.notEqual(craftDuringFollow?.reason, 'busy', 'owner new command must interrupt follow directly');
    assert.equal(getWork(), null, 'follow should be preempted by owner command');
    assert.ok(!messages.slice(-2).some(m => m.includes('先叫我「停下」')), 'must not ask owner to stop before switching from follow');

    // follow 期间允许 15 分钟新版本小向导就近合成+送礼，并在结束后自动恢复跟随
    const prevAliceEnt = bot.players.Alice.entity;
    bot.players.Alice.entity = { position: new Vec3(2, 64, 0) };
    await act('follow_player', 'Alice');
    assert.equal(getWork().mode, 'follow');
    const checkinTimer = timers.get(900000);
    assert.ok(checkinTimer, 'progress_checkin_15m timer should be registered');
    now += 15 * 60000;
    output = {
      goal: '送木桶体验',
      tipId: 'barrel',
      steps: [{ action: 'craft', args: { item: 'barrel', count: 1 } }, { action: 'give', args: { item: 'barrel', count: 1 } }],
      say: '送你个新版木桶喵~',
    };
    bot.followed = null;
    await checkinTimer();
    await tick();
    assert.equal(getWork()?.mode, 'follow', 'follow mode preserved across 15m companion gift');
    assert.equal(bot.followed, 'Alice', 'follow resumed automatically after 15m gift');
    await act('stop_action', 'Alice');
    if (prevAliceEnt === undefined) delete bot.players.Alice.entity;
    else bot.players.Alice.entity = prevAliceEnt;

    const mine = { action: 'mine', args: { target: 'iron', count: 16 } };
    const run = dispatchPlannerDecision({ steps: [mine] }, playerEvent);
    const finish = bot.finish, signal = bot.signal;
    bot.workArgs.onProgress(3, 16);
    await advance(4, { ...swap, priority: 0.6 });
    assert.match(requests.at(-1)[1].content, /"completed":3,"target":16/);
    assert.equal(signal.aborted, false);
    await advance(4, { ...swap, priority: 0.61, switchSay: '' });
    assert.equal(signal.aborted, true);
    assert.match(messages.at(-1), /镐子.*箱子.*喵/);
    finish({ ok: false });
    await run;

    // 追加步骤、单轮跳过都不能让旧步骤的迟到回复抢占新工作。
    const plan = dispatchPlannerDecision({ steps: [mine, mine], skipNextPlanning: true }, playerEvent);
    const before = requests.length;
    await advance(4, swap);
    assert.equal(requests.length, before);
    await advance(4, { planMode: 'append', steps: Array(4).fill({ action: 'store' }) });
    assert.equal(bot.probe.reviewTask().info.remaining.length, 1);
    await advance(4, { planMode: 'append', action: 'store' });
    assert.equal(bot.probe.reviewTask().info.remaining.length, 2);
    const stale = advance(4, 'delay');
    await tick();
    bot.finish({ ok: true, mined: 16 });
    await tick();
    output = swap;
    release();
    await stale;
    assert.equal(bot.signal.aborted, false);
    assert.equal(messages.filter(x => x === swap.switchSay).length, 1);
    bot.stock = [{ name: 'raw_iron', count: 3 }];
    bot.finish({ ok: true, mined: 16 });
    await plan;
    assert.equal(bot.stock.length, 0, 'appended deposit completed');

    // 完成、聊天、停止、失败和迟到响应都不能把本轮跳过转嫁给后续任务。
    const completed = dispatchPlannerDecision({ steps: [mine], skipNextPlanning: true }, playerEvent);
    bot.finish({ ok: true, mined: 16 });
    await completed;
    const completedAt = requests.length;
    await advance(4, { planMode: 'idle' });
    assert.equal(requests.length, completedAt + 1);

    await act('start_fishing', 'Alice');
    bot.stock.push({ name: 'cod', count: 2 });
    await advance(4, { planMode: 'append', action: 'store', skipNextPlanning: true });
    assert.match(requests.at(-1)[1].content, /"completed":2,"target":64/);
    assert.equal(getWork().next.steps.length, 1);
    const fishing = bot.finish;
    await dispatchPlannerDecision({ action: 'chat', say: '还在钓呢' }, playerEvent);
    const beforeSkip = requests.length;
    await advance(4, swap);
    assert.equal(requests.length, beforeSkip);
    await advance(4, { planMode: 'continue', skipNextPlanning: true });
    await act('stop_action', 'Alice');
    fishing({ ok: true });
    await tick();
    assert.ok(bot.stock.length > 0, 'cancelled fish must not run its deferred store');
    await advance(4, { planMode: 'idle' });
    assert.equal(requests.length, beforeSkip + 2, 'stop discards the unused skip');

    await act('mine_ore', 'Alice');
    const pending = advance(4, 'delay');
    await tick();
    await act('stop_action', 'Alice');
    bot.finish({ ok: false });
    await act('follow_player', 'Alice');
    output = swap;
    release();
    await pending;
    assert.equal(getWork()?.mode, 'follow', 'late reply after stop cannot replace new follow');
    await act('stop_action', 'Alice');

    for (const policy of ['stop', 'continue', 'replan']) {
      bot.stock = [{ name: 'raw_iron', count: 3 }];
      const retryCount = requests.length;
      const work = dispatchPlannerDecision(parse({ skipNextPlanning: true,
        steps: [{ ...mine, onFailure: policy }, { action: 'store' }] }), playerEvent);
      output = { action: 'mine', args: { target: 'iron' }, onFailure: 'replan' };
      bot.finish({ ok: false, reason: 'test_failure' });
      await work;
      if (policy === 'replan') {
        bot.finish({ ok: false, reason: 'test_failure' });
        await tick();
      }
      assert.equal(requests.length - retryCount, policy === 'replan' ? 1 : 0);
      assert.equal(bot.stock.length, policy === 'continue' ? 0 : 1);
    }
    await act('stop_action', 'Alice');
    bot.chat = saved;
    bot.pathfinder.isMoving = moving;
    runtimeConfig.proactiveIntervalMs = 60000;
    schedule();
  }
  globalThis.fetch = async () => Response.json({ choices: [{ message: { content: '{"action":"chat","say":"你好"}' } }] });
  const running = dispatchPlannerDecision({ steps: [
    { action: 'mine', args: { target: 'iron' } }, { action: 'store' },
  ] }, playerEvent);
  await tick();
  const priorEpoch = getEpoch();
  assert.equal(bot.workArgs.target, 'iron');
  const ask = await dispatchPlayerCommand({ username: 'Bob', source: 'panel', message: '今天天气怎么样？' });
  assert.equal(ask.ok, true);
  assert.equal(getEpoch(), priorEpoch, 'chat must not invalidate voice or work');
  bot.stock = [{ name: 'raw_iron', count: 2 }];
  bot.finish({ ok: true, mined: 2 });
  await running;
  assert.equal(bot.stock.length, 0, 'store after conversation');
  bot.stock = [{ name: 'coal', count: 3 }];
  await dispatchPlannerDecision({ steps: [{ action: 'home' }, { action: 'store' }] }, playerEvent);
  assert.equal(bot.stock.length, 0, 'home must not abort its own plan');

  bot.build = { paused: true, activeJob: { jobId: 'dawn', pausedReason: 'night' } };
  await simulateDawn();
  await act('mine_ore', 'Alice');
  const mining = bot.signal;
  await bot.timers.get(1200)();
  bot.build = null;
  assert.equal((await act('resume_build', 'Alice')).reason, 'no_paused_job');
  bot.emit('messagestr', 'Alice has requested to teleport to you. /tpaccept', 'system');
  await dispatchPlannerDecision({ action: 'follow' }, { type: 'rare_fishing_loot' });
  assert.equal(mining.aborted, false);
  assert.equal(getWork().mode, 'mine');
  await act('stop_action', 'Alice');
  assert.equal(mining.aborted, true);
  bot.finish({ ok: false });
  await tick();

  // 避险时本批已拾取的物品只计一次。短暂低血量不会导致抢跑。
  const resume = bot.probe.resumeAfterRetreat;
  await act('mine_ore', 'Alice');
  bot.stock.push({ name: 'raw_iron', count: 31 });
  await act('flee_danger', '', { reason: 'lava' });
  bot.finish({ ok: false });
  await tick();
  resume();
  assert.equal(getWork(), null);
  now += 10001;
  bot.health = 7;
  resume();
  assert.equal(getWork(), null);
  bot.health = 20;
  resume();
  assert.equal(getWork().currentCount, 31);
  bot.stock[0].count++;
  bot.finish({ ok: true, mined: 1 });
  await tick();
  assert.equal(getWork().currentCount, 32);
  await act('flee_danger', '', { reason: 'lava' });
  now += 10001;
  resume();
  assert.equal(getWork(), null, 'repeated danger must not loop the same batch');
  await act('stop_action', 'Alice');
  bot.finish({ ok: false });
  await tick();

  await act('mine_wood', 'Alice');
  await act('flee_danger', '', { reason: 'lava' });
  bot.finish({ ok: false });
  await tick();
  await act('stop_action', 'Alice');
  now += 10001;
  resume();
  assert.equal(getWork(), null, 'stop invalidates the suspended collection');
  for (const mode of ['guard', 'follow']) {
    await act(mode === 'guard' ? 'toggle_guard' : 'follow_player', 'Alice');
    await act('flee_danger', '', { reason: 'lava' });
    now += 10001;
    delete bot.players.Alice.entity;
    resume();
    assert.equal(getWork(), null, 'do not claim to follow without a target');
    bot.players.Alice.entity = { position: bot.entity.position.offset(2, 0, 0) };
    resume();
    assert.equal(getWork()?.mode, mode);
    await act('stop_action', 'Alice');
  }

  const commands = [];
  for (const interruption of ['expired', 'dimension', 'distance', 'new_command']) {
    await act('mine_wood', 'Alice');
    await act('flee_danger', '', { reason: 'lava' });
    bot.finish({ ok: false });
    await tick();
    now += interruption === 'expired' ? 61000 : 10001;
    if (interruption === 'dimension') bot.game.dimension = 'the_nether';
    if (interruption === 'distance') bot.entity.position.x += 40;
    if (interruption === 'new_command') await act('follow_player', 'Alice');
    resume();
    assert.equal(getWork()?.mode, interruption === 'new_command' ? 'follow' : undefined);
    bot.game.dimension = 'overworld';
    bot.entity.position.x = 0;
    resume();
    assert.notEqual(getWork()?.mode, 'tree', 'discarded checkpoint must stay discarded');
    await act('stop_action', 'Alice');
  }
  const respondToQuery = bot.chat;
  bot.chat = line => {
    commands.push(line);
    if (line.startsWith('/geminicat_player_state ')) respondToQuery(line);
  };
  bot.emit('death');
  const recovery = getRecovery();
  await act('stop_action', 'Alice');
  await bot.timers.get(3500)();
  await recovery;
  assert.ok(!commands.includes('/back'), 'stop supersedes death recovery');

  // #113 #1: flee_danger must clear guardMode so subsequent commands are not fake-busy.
  await act('toggle_guard', 'Alice');
  await act('flee_danger', 'Alice', { reason: 'creeper' });
  const postFleeMine = await act('mine_ore', 'Alice');
  assert.equal(postFleeMine.ok, true, 'flee_danger must clear guardMode instead of leaving fake-busy');
  await act('stop_action', 'Alice');
  bot.finish({ ok: false });
  await tick();

  // 问号不应在语音标准化中丢失。所有主动输入都进入主脑，系统回执不进入。
  const inputs = [];
  globalThis.fetch = async (url, init) => {
    const prompt = JSON.parse(init.body).messages.at(-1).content;
    const event = JSON.parse(prompt.split('# 唤醒事件\n').at(-1));
    inputs.push(event.message);
    return Response.json({ choices: [{ message: { content: '{"emote":"happy"}' } }] });
  };
  await act('follow_player', 'Alice');
  for (const source of ['voice', 'chat', 'panel']) {
    for (const message of ['钓鱼？', '嗯嗯', '好耶', '哈哈哈哈', '我不想钓鱼了', '我刚才差点掉进岩浆里',
      '刚才那个苦力怕吓死我了', '帮我钓三条鱼，然后回家', '不要回家', '给我三把铁剑', '回家?', '猫猫，停下？', '刚才差点要喊救命']) {
      now += 10000;
      const result = await dispatchPlayerCommand({ username: 'Alice', source, message });
      assert.equal(result.route, 'slow_planner', message);
      assert.equal(inputs.at(-1), message);
      assert.equal(getWork()?.mode, 'follow');
    }
  }
  const receipt = {};
  bot.emit('message', receipt, 'system');
  bot.emit('chat', 'Alice', '停', null, receipt);
  await tick();
  assert.equal(getWork()?.mode, 'follow');
  const stopReply = await dispatchPlayerCommand({ username: 'Alice', source: 'voice', message: '猫猫，停下！' });
  assert.equal(stopReply.intent, 'stop_action');
  assert.ok(!getWork());
  const help = await dispatchPlayerCommand({ username: 'Alice', source: 'voice', message: '有苦力怕，快跑！' });
  assert.equal(help.intent, 'flee_danger');
  await act('stop_action', 'Alice');
  // 主脑可能乱序返回。后来的聊天不取代动作，后来的动作或 stop 可以。
  const send = message => dispatchPlayerCommand({ username: 'Alice', source: 'panel', message });
  const modelReply = action => Response.json({ choices: [{ message: { content: JSON.stringify({ action }) } }] });
  for (const waitFor of ['model', 'new_action', 'stop', 'slow_chat', 'new_chat', 'fast_action']) {
    now += 10000;
    let release;
    let first = true;
    globalThis.fetch = async url => {
      assert.ok(!String(url).includes('8765'), 'no local routing requests');
      if (!first) return modelReply(waitFor === 'new_action' ? 'back' : waitFor === 'slow_chat' ? 'store' : 'chat');
      first = false;
      return new Promise(resolve => {
        release = () => resolve(modelReply(['slow_chat', 'new_chat'].includes(waitFor) ? 'chat' : 'store'));
      });
    };
    bot.stock = [{ name: 'coal', count: 2 }];
    const pending = send('前一句' + waitFor + '呢');
    await tick();
    if (waitFor === 'stop') await act('stop_action', 'Alice');
    else if (waitFor === 'fast_action') await send('挖矿');
    else await send('后一句' + waitFor);
    assert.ok(release, waitFor);
    release();
    const result = await pending;
    await tick();
    const replaced = ['new_action', 'stop', 'new_chat', 'fast_action'].includes(waitFor);
    assert.equal(result.ok, !replaced, waitFor);
    assert.equal(bot.stock.length, replaced ? 1 : 0, waitFor);
    if (waitFor === 'fast_action') {
      assert.equal(getWork()?.mode, 'mine');
      await act('stop_action', 'Alice');
      bot.finish({ ok: false });
      await tick();
    }
  }

  // #113 PR #114 regression guard: in-flight chat planning must NOT swallow death /back recovery.
  let releaseChat;
  globalThis.fetch = async () => new Promise(resolve => {
        releaseChat = () => resolve(Response.json({ choices: [{ message: { content: '{"action":"chat","say":"没事啦"}' } }] }));
      });
  commands.length = 0;
  bot.emit('death');
  const recoveryDuringChat = getRecovery();
  const chatInFlight = dispatchPlayerCommand({ username: 'Alice', source: 'panel', message: '没事吧？' });
  await tick();
  await bot.timers.get(3500)();
  await recoveryDuringChat;
  assert.ok(commands.includes('/back'), 'in-flight chat planning must not block death /back recovery');
  assert.ok(releaseChat, 'chat planner reached the model before /back');
  releaseChat();
  await chatInFlight;
}

async function checkContinuousWork() {
  const probe = runNodeProbe('(' + continuousWorkProbe.toString() + ')().then(() => process.exit(0), err => { console.error(err); process.exit(1); });',
    { OWNER_USERNAME: 'Alice', VOICE_ENABLED: 'false', PROACTIVE_TASK_INTERVAL_MS: '', PROACTIVE_IDLE_INTERVAL_MS: '' });
  assert.equal(probe.status, 0, probe.stderr || probe.stdout);
  const calls = [];
  let finish;
  const queue = createTranscriptDispatcher(async ({ text }) => {
    calls.push(text);
    if (text === 'busy') await new Promise(resolve => { finish = resolve; });
    else queue.clear();
  });
  const busy = queue.dispatch({ text: 'busy', meta: {} });
  void queue.dispatch({ text: '过期待办', meta: {} });
  void queue.dispatch({ text: '停', meta: { priority: true } });
  void queue.dispatch({ text: '回家', meta: { priority: true } });
  assert.deepEqual(calls, ['busy', '停', '回家']);
  finish();
  await busy;
  assert.equal(calls.length, 3);
  const ordered = [];
  let unlock;
  const fifo = createTranscriptDispatcher(async item => {
    ordered.push(item.text);
    if (item.text === '你好') await new Promise(resolve => { unlock = resolve; });
  });
  const first = fifo.dispatch({ text: '你好', meta: {} });
  void fifo.dispatch({ text: '帮我收小麦', meta: {} });
  void fifo.dispatch({ text: '哈哈哈哈', meta: {} });
  unlock();
  await first;
  assert.deepEqual(ordered, ['你好', '帮我收小麦', '哈哈哈哈']);
  const { scoreThreat } = await import('../src/threatScore.js');
  assert.deepEqual(scoreThreat({ hp: 16, nearby: [{ type: 'creeper', dist: 12.1 }] }),
    { score: 0, hostiles: 0, fast_path: true });
  assert.deepEqual(scoreThreat({ hp: 20, nearby: [{ type: 'creeper', dist: 6 }, { type: 'zombie', dist: 5 }] }),
    { score: 4.3, hostiles: 2 });
  assert.deepEqual(scoreThreat({ hp: 15.5, nearby: [null, { type: 'zombie', dist: null }] }),
    { score: 1.12, hostiles: 0 });
  const { buildFallbackDecision, parsePlannerOutput } = await import('../src/plannerBridge.js');
  const fallback = message => buildFallbackDecision({ type: 'chat', message });
  for (const text of ['你喜欢钓鱼吗', '我不想钓鱼了', '钓鱼？', '帮我钓三条鱼，然后回家', '刚才差点把火把弄丢了',
    '不要挖煤', '煤矿', '快跑？', '钓鱼然后睡觉', '回家吗', '我想聊聊收纳袋']) {
    assert.equal(fallback(text).action, 'chat', text);
  }
  assert.equal(fallback('帮我去钓鱼吧！').action, 'fish');
  assert.equal(fallback('帮我砍树').action, 'mine');
  assert.equal(parsePlannerOutput('{"emote":"happy"}').action, 'chat');
  assert.equal(parsePlannerOutput('{"emote":"stop"}'), null);
  const { extractTaskPayload } = await import('../../panel/server.js');
  const work = { mode: 'fish', currentCount: 3, targetStack: 64 };
  assert.deepEqual(extractTaskPayload({ continuousWork: work }).continuousWork, work);
  assert.equal(extractTaskPayload({}).continuousWork, null);
  return { immediateAck: true, stopAndHome: true, outcome: true, incrementalHarvest: true,
    coopOrders: true, twoSpeakers: true, busyReply: true, deferredJoin: true, dimensionRouting: true,
    followPatrol: true, visitQuota: true, netherPreparation: true, soloUuidFallback: true, noSelfBusy: true, noiseBlockedBeforeAsr: true, perSpeakerCooldown: true };
}

async function checkFoodOfferInteraction() {
  for (const claim of [true, false]) {
    for (const previous of [0, 3]) {
      const food = {
        name: 'cooked_beef', slot: 10, count: previous,
        componentMap: new Map([['custom_data', { data: { type: 'compound', value: {
          PublicBukkitValues: { type: 'compound', value: { 'geminicat:mill_food': { type: 'string', value: 'tripes' } } },
        } } }]]),
      };
      const steak = { name: 'cooked_beef', slot: 9, count: 5 };
      const events = [];
      const bot = Object.assign(new EventEmitter(), {
        username: 'GeminiCat', entity: { position: new Vec3(0, 64, 0) },
        players: {
          Alice: { username: 'Alice', entity: { position: new Vec3(1, 64, 0) } },
          Bob: { username: 'Bob', entity: { position: new Vec3(2, 64, 0) } },
        },
        inventory: { items: () => food.count ? [steak, food] : [steak] },
        async equip(item) {
          assert.equal(item.slot, 10);
          item.slot = 36;
          this.heldItem = item;
        },
        async lookAt() {},
        async tossStack(item) {
          assert.equal(item.slot, 36);
          assert.equal(item.count, 2);
          item.count = 0;
        },
        async clickWindow(slot, button, mode) {
          assert.deepEqual([slot, button, mode], [36, 0, 4]);
          food.count--;
        },
        chat(msg) {
          events.push(msg);
          if (msg === '/millfood GeminiCat tripes 2') food.count += 2;
          if (msg === '/millfood Bob tripes 2') this.emit('messagestr', '[千年美食] 已发放 牛肚 x2 给 Bob。');
          if (msg === '/minecraft:item replace entity GeminiCat hotbar.0 with minecraft:air') food.count = 0;
          if (msg.includes('PublicBukkitValues:{"geminicat:mill_food":"tripes"}') && msg.endsWith('] 2')) food.count -= 2;
        },
      });
      const body = attachBodyLanguage(bot);
      try {
        const gift = giftMillenaireFood(bot, { query: 'tripes', ownerName: 'Alice', recipient: 'Bob', bodyLanguage: body, offerDurationMs: 300 });
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(getActiveFoodOffer()?.count, 2);
        body.trigger('shy', { force: true });
        assert.equal(claimActiveFoodOffer('Alice'), false);
        if (claim) assert.equal(claimActiveFoodOffer('Bob'), true);
        const result = await gift;
        assert.equal(result.deliveredMode, claim ? 'claimed_by_right_click' : 'tossed');
        assert.equal(result.count, 2);
        assert.equal(food.count, previous);
        assert.equal(steak.count, 5);
        assert.equal(getActiveFoodOffer(), null);
        const emotes = events.filter(m => m.startsWith('/geminicat_emote')).map(m => m.split(' ').slice(2).join(' '));
        assert.deepEqual(emotes, ['offer_food 20 Bob', 'offer_food 0', claim ? 'happy 64' : 'offer 50']);
      } finally {
        body.stop();
      }
    }
  }
  return { movedSlot: true, originalStackPreserved: true, claimAndTimeout: true };
}

async function checkIssue111() {
  const owner = { username:'Alice', type:'player', name:'player', position:new Vec3(2,64.5,0) };
  const events = [];
  const bot = Object.assign(new EventEmitter(), {
    username:'GeminiCat', _client:{}, game:{dimension:'overworld'}, entity:{position:new Vec3(0,64,0)},
    players:{ Alice:{username:'Alice', entity:{isValid:false, position:new Vec3(90,64,0)}} },
    entities:{ 2:owner, 3:{username:'Bob', type:'player', position:new Vec3(1,64,0)} },
    inventory:{ items:()=>[], emptySlotCount:()=>0 },
    world:{ raycast:()=>null },
    async lookAt(pos) { events.push(['look',pos.x]); },
    chat(msg) {
      events.push(msg);
      if (msg.startsWith('/millfood Alice ')) this.emit('messagestr', '[千年美食] 已发放 料理 x1 给 Alice。');
    },
  });
  assert.equal(resolvePlayerTarget(bot,'ALICE').entity, owner);
  delete bot.players.Alice;
  const snapshot = buildWorldSnapshot(bot,{ownerUsername:'alice', ownerOnline:false});
  assert.equal(snapshot.ownerOnline, true);
  assert.equal(snapshot.ownerDist, 2.1);
  assert.equal(snapshot.companionMode, 'by_player');
  assert.ok(snapshot.nearby.some(e => e.type === 'Alice'));
  assert.doesNotMatch(groundPlayerReply(bot,'alice','我看不到你呀'), /看不到/);
  assert.equal(groundPlayerReply(bot,'alice','看不到你盖的屋顶'), '看不到你盖的屋顶');
  assert.equal(resolvePlayerTarget(bot,'Carol').online, false);
  const follow = { ...bot, registry:minecraftData('1.21.11'), pathfinder:{
    setMovements(){}, setGoal(goal){ this.target = goal?.entity; },
  }};
  assert.ok(followMacro(follow,'ALICE',2,{smoothEnabled:false}));
  assert.equal(follow.pathfinder.target,owner);
  stopFollowMacro(follow);

  // 模拟完工时另有任务占手、日常满包、点单超时。只给目标玩家一份，不能把样品掉在地上。
  const body = attachBodyLanguage(bot,{isEnabled:()=>false});
  const gifter = attachFoodGifter(bot,{bodyLanguage:body, isBusy:()=>true, getOwnerName:()=>'Bob'});
  try {
    for (const reason of ['housewarming','cozy','owner_request']) {
      events.length = 0;
      const gift = reason === 'housewarming' ? gifter.triggerHousewarmingGift('norman','小屋','ALICE')
        : giftMillenaireFood(bot,{recipient:'alice',query:'ikayaki',reason,bodyLanguage:body,offerDurationMs:250});
      await new Promise(resolve => setImmediate(resolve));
      const pending = getActiveFoodOffer();
      assert.equal(pending?.intendedRecipient,'Alice');
      const show = events.findIndex(e => typeof e === 'string' && e.includes(' offer_food ') && e.endsWith(' Alice ' + pending.foodId));
      if (reason === 'housewarming') {
        // 忙碌直给模式（direct=true，Issue #137）不抢视角/不收盾，直接触发 offer_food 主手展示
        assert.ok(show >= 0 && !events.slice(0, show).some(e => e[0] === 'look'));
      } else {
        assert.ok(show > 0 && events.slice(0, show).some(e => e[0] === 'look' && e[1] === 2));
      }
      assert.equal(claimActiveFoodOffer('Bob'),false);
      if (reason !== 'owner_request') assert.ok(claimActiveFoodOffer('Alice'));
      const result = await gift;
      assert.equal(result.confirmed,true);
      assert.equal(result.deliveredMode,reason === 'owner_request' ? 'offered_direct' : 'claimed_by_right_click');
      assert.deepEqual(events.filter(e => typeof e === 'string' && e.startsWith('/millfood ')),
        [`/millfood Alice ${pending.foodId} ${pending.count}`]);
      assert.ok(events.includes('/geminicat_emote GeminiCat offer_food 0'));
    }
  } finally {
    gifter.stop();
    body.stop();
  }
  return { nearbyPlayer:true, follow:true, fullInventory:true, housewarming:true, offerTimeout:true };
}

async function checkCoopMealsAndOutfits() {
  const bot = Object.assign(new EventEmitter(), {
    username: 'GeminiCat', _client: {}, entity: { onGround: true }, game: { dimension: 'overworld' },
    players: { Alice: { username: 'Alice' }, Bob: { username: 'Bob' } },
    inventory: { slots: [], emptySlotCount: () => 0, items: () => [] },
    chat(msg) {
      if (msg.startsWith('/millfood ')) {
        this.emit('messagestr', '[千年美食] 已发放 料理 x1 给 ' + msg.split(' ')[1] + '。');
      }
      if (msg.startsWith('/millgear ')) this.emit('messagestr', '[MillGear] OK: norman -> GeminiCat');
    },
  });
  const gifter = attachFoodGifter(bot, { getOwnerName: () => 'Alice' });
  try {
    assert.equal((await gifter.giftNow({ recipient: 'Bob' })).recipient, 'Bob');
    assert.equal((await gifter.triggerHousewarmingGift('norman', '小屋', 'Bob')).recipient, 'Bob');
    delete bot.players.Bob;
    assert.equal((await gifter.giftNow({ recipient: 'Bob' })).reason, 'recipient_offline');
    assert.equal((await gifter.triggerHousewarmingGift('norman', '小屋', 'Bob')).recipient, 'Alice');
    assert.equal((await gifter.giftNow({ reason: 'cozy' })).recipient, 'Alice');
  } finally {
    gifter.stop();
  }

  const gear = getGearCatalog();
  const registry = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT,
    'paper_plugin_wand/src/main/resources/millenaire_gear_registry.json'), 'utf8'));
  assert.deepEqual(registry.items, gear);
  const sets = getArmorSetsCatalog();
  assert.equal(sets.length, 7);
  for (const { id } of sets) {
    const pieces = gear.filter(g => g.equipmentAsset === id);
    assert.deepEqual(pieces.map(g => g.slot).sort(), ['CHEST', 'FEET', 'HEAD', 'LEGS']);
    assert.equal(matchGearByQuery(id).matchKind, 'armor_set');
    const slots = bot.inventory.slots;
    for (let i = 5; i <= 8; i++) slots[i] = { name: 'netherite_armor' };
    bot.inventory.items = () => pieces.map(piece => ({
      name: piece.material.toLowerCase(), custom_data: { PublicBukkitValues: { 'geminicat:mill_gear': piece.id } },
    }));
    bot.equip = async (item, dest) => { slots[{ head: 5, torso: 6, legs: 7, feet: 8 }[dest]] = item; };
    const outfit = await equipRequestedGear(bot, matchGearByQuery(id));
    assert.equal(outfit.complete, true, id);
    assert.equal(outfit.equipped, 4);
  }
  assert.equal(matchGearByQuery('诺曼全套').arg, 'culture:norman');
  assert.equal(matchGearByQuery('诺曼文明合集').arg, 'culture:norman');
  assert.equal(matchGearByQuery('塞尔柱文明').arg, 'culture:seljuk');
  assert.equal(gear.filter(g => g.culture === 'norman').length, 9);
  assert.equal(gear.filter(g => g.culture === 'seljuk').length, 6);
  bot.inventory.slots[8] = { name: 'golden_boots' };
  bot.inventory.slots[6] = { name: 'elytra' };
  bot.game.dimension = 'the_nether';
  bot.entity.elytraFlying = true;
  bot.inventory.items = () => gear.filter(g => g.equipmentAsset === 'norman').map(g => ({
    componentMap: new Map([['custom_data', { data: { PublicBukkitValues: { 'geminicat:mill_gear': g.id } } }]]),
  }));
  const res = await giftMillenaireGear(bot, { query: 'norman', forBot: true });
  assert.equal(res.status, 'partial_equip');
  assert.match(res.message, /2\/4/);
  assert.deepEqual(new Set(res.outfit.protectedSlots), new Set(['下界金装', '飞行鞘翅']));
  assert.equal(bot.inventory.slots[8].name, 'golden_boots');
  assert.equal(bot.inventory.slots[6].name, 'elytra');
  bot.equip = async () => {}; // API 正常返回但服务器未更新目标槽
  bot.inventory.slots[5] = null;
  const rejected = await equipRequestedGear(bot, matchGearByQuery('norman_helmet'));
  assert.deepEqual(rejected.missing, ['norman_helmet']);
  return { initiatorFirst: true, ownerFallback: true, armorSets: sets.length, slotVerification: true };
}

async function checkDailyPlay() {
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(0, 64, 0) }, game: { dimension: 'overworld' },
    chat() {}, players: {}, entities: {}, inventory: { items: () => [], emptySlotCount: () => 36 },
  });
  const back = () => goBackMacro(bot, { waitMs: 0 });
  assert.equal((await back()).reason, 'back_unconfirmed');
  bot.chat = () => { bot.entity.position.x++; };
  assert.equal((await back()).ok, false, '走动不算传送');
  bot.chat = () => bot.emit('forcedMove');
  assert.equal((await back()).ok, false, '原位同步不算返回');
  bot.chat = () => { bot.entity.position.x++; bot.emit('forcedMove'); };
  assert.equal((await back()).ok, true);
  bot.chat = () => { bot.game.dimension = 'the_nether'; };
  assert.equal((await back()).ok, true);
  const ac = new AbortController();
  let sent = 0;
  bot.chat = () => { sent++; };
  const pending = goBackMacro(bot, { signal: ac.signal });
  ac.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(goBackMacro(bot, { signal: ac.signal }), { name: 'AbortError' });
  assert.equal(sent, 1);
  assert.equal(bot.listenerCount('forcedMove'), 0);

  const file = path.join(tempRoot, 'daily-chests.json');
  const bs = new BaseStateManager(file);
  const a = new Vec3(4, 64, 0), b = a.offset(1, 0, 0);
  const barrel = extractChestBlockOpts({ name: 'barrel' }, 'minecraft:overworld');
  // 老存档没有维度。没复见之前，不能仅凭同坐标的空气就删掉记录。
  bs.upsertSharedChest(a, { emerald: 17 });
  bot.blockAt = () => ({ name: 'air' });
  bs.reconcileNearbyChests(bot);
  assert.equal(bs.getSharedChests().length, 1);
  bs.touchSharedChestDiscovery(a, barrel);
  bs.reconcileNearbyChests(bot); // 下界同坐标
  assert.equal(bs.getSharedChests().length, 1);
  bot.game.dimension = 'overworld';
  bs.setSharedChestsEnabled(false);
  bs.reconcileNearbyChests(bot);
  bs.setSharedChestsEnabled(true);
  bs.reconcileNearbyChests(bot, 1); // 超出核对半径
  bot.isTempChestPos = () => true;
  bs.reconcileNearbyChests(bot);
  bot.isTempChestPos = () => false;
  bot.blockAt = () => null; // 未加载
  bs.reconcileNearbyChests(bot);
  assert.equal(bs.getSharedChests()[0].items.emerald, 17);
  bot.blockAt = () => ({ name: 'air' });
  bs.reconcileNearbyChests(bot);
  assert.equal(new BaseStateManager(file).getSharedChests().length, 0);

  bs.upsertSharedChest(a, { diamond: 7, emerald: 9 }, { dimension: 'overworld', type: 'left', facing: 'north' });
  bs.setChestCategory(b, '矿石');
  assert.equal(bs.getChestEffectiveCategory(a), 'ores');
  assert.equal(bs.getChestEffectiveCategory(a.offset(-1, 0, 0)), 'misc');
  bot.blockAt = pos => ({ name: pos.x === b.x ? 'chest' : 'air' });
  bs.reconcileNearbyChests(bot);
  const [single] = new BaseStateManager(file).getSharedChests();
  assert.equal(single.x, b.x);
  assert.equal(single.category, 'ores');
  assert.ok(!single.secondary);
  assert.deepEqual(single.items, {});
  assert.equal(chestSyncTime(single), 0);
  bs.upsertSharedChest(b, { emerald: 9 }, { type: 'single' });
  assert.deepEqual(bs.getSharedChests()[0].items, { emerald: 9 });
  assert.equal(chestSyncTime({ lastSeenAt: 1234 }), 1234);

  // 一株成熟地狱疣、一株幼苗、一株成熟小麦。按真实主脑入口检查，避免只测常量。
  bot.registry = { blocksByName: { nether_wart: { id: 1 }, wheat: { id: 2 } } };
  bot.findBlock = () => null;
  bot.findBlocks = ({ matching }) => matching === 1 ? [a, b] : matching === 2 ? [a.offset(2, 0, 0)] : [];
  bot.blockAt = pos => ({ name: pos.x === 6 ? 'wheat' : 'nether_wart',
    getProperties: () => ({ age: pos.x === 6 ? 7 : pos.x === 4 ? 3 : 1 }) });
  const { env } = buildWorldSnapshot(bot, { includeEnv: true });
  assert.equal(env.totalCropCount, 3);
  assert.equal(env.matureCropCount, 2);
  return { backConfirmed: true, nearbyChestLifecycle: true, cropCounts: true };
}

async function checkIssue164Exploration() {
  const { scoreThreat, THREAT_TIERS } = await import('../src/threatScore.js');
  const { attachEndExploration } = await import('../src/endExploration.js');
  const { attachNetherSurvival } = await import('../src/netherSurvival.js');
  const { nearestShore } = await import('../src/tacticalCombat.js');
  const registry = minecraftData('1.21.11');
  const originalNow = Date.now;
  let now = 100000;
  const cleanups = [];
  const flush = () => new Promise(resolve => setImmediate(resolve));

  function fixture(dimension = 'the_end', guard = false, follow = true) {
    const owner = { username: 'Alice', onGround: true, position: new Vec3(8.5, 64, 0.5) };
    const entity = { id: 1, onGround: true, yaw: -Math.PI / 2, position: new Vec3(0.5, 64, 0.5),
      velocity: new Vec3(0, 0, 0), effects: {} };
    const keys = {}, messages = [], used = [], stock = [], marks = [], slots = [];
    const bot = Object.assign(new EventEmitter(), {
      username: 'GeminiCat', registry, health: 20, food: 18, entity, entities: {},
      game: { dimension }, players: { Alice: { entity: owner } }, world: { raycast: () => null },
      inventory: { items: () => stock, slots },
      pathfinder: { setMovements(m) { bot.moves = m; }, setGoal(g) { bot.goal = g; } },
      movement: { heuristic: { get: () => null }, getYaw: () => -Math.PI / 2 },
      setControlState(k, v) { keys[k] = v; },
      clearControlStates() { for (const k of Object.keys(keys)) keys[k] = false; },
      async look(yaw) { entity.yaw = yaw; }, async lookAt(p) { bot.aim = p; },
      chat: text => messages.push(text),
      async equip(item, slot) {
        if (slot === 'hand') bot.heldItem = item;
        else slots[{ feet: 8, torso: 6, head: 5 }[slot]] = item;
      },
      activateItem() { used.push(bot.heldItem.name); },
      async consume() { used.push(bot.heldItem.name); },
      async elytraFly() { entity.elytraFlying = true; },
      terrain: (x, y) => y === 63 ? 'end_stone' : 'air',
      blockAt(pos) {
        const p = pos.floored();
        const name = bot.terrain(p.x, p.y, p.z);
        const solid = !['air', 'water', 'lava', 'flowing_lava', 'fire', 'soul_fire'].includes(name);
        return { name, type: registry.blocksByName[name]?.id, position: p, metadata: 0,
          boundingBox: solid ? 'block' : 'empty', shapes: solid ? [[0, 0, 0, 1, 1, 1]] : [] };
      },
      findBlock: () => null,
    });
    const getOwner = () => follow ? 'Alice' : '';
    const nether = attachNetherSurvival(bot, { getOwner, findShore: nearestShore, isBusy: () => true });
    const end = attachEndExploration(bot, { getOwner, say: bot.chat, isBusy: nether.isRescuing,
      structuredMemory: { getLandmarks: () => marks,
        addLandmark: (name, pos, category, dimension) => marks.push({ name, ...pos, category, dimension }) } });
    cleanups.push(() => {
      stopFollowMacro(bot);
      end.stop();
      nether.stop();
      assert.equal(bot.listenerCount('physicsTick'), 0);
    });
    if (follow) followMacro(bot, 'Alice', guard ? 3 : 2, {
      guard, smoothEnabled: true, isRescuing: () => end.isRescuing() || nether.isRescuing(),
    });
    function tick(ms = 50) { now += ms; bot.emit('physicsTick'); }
    function drop(y) { entity.onGround = false; entity.velocity.y = -0.7; entity.position.y = y; tick(); }
    return { bot, owner, entity, keys, messages, used, stock, slots, marks, tick, drop, end };
  }

  Date.now = () => now;
  try {
    const { bot } = fixture();
    const mob = (name, metadata = {}) => ({ name, metadata, position: new Vec3(3, 64, 0) });
    const shell = mob('shulker', { 15: 4 });
    bot.entities = { shell, calm: mob('enderman', { 16: 42 }), pig: mob('piglin'), zombie: mob('zombified_piglin') };
    assert.equal(isHostileThreatEntity(shell), false);
    assert.equal(isEngageableHostile(shell), false);
    assert.equal('shulker' in THREAT_TIERS, false);
    assert.equal(scoreThreat({ hp: 20, nearby: [{ type: 'shulker', dist: 1 }] }).hostiles, 0);
    assert.deepEqual(nearbyThreats(bot, 16), []);
    for (const name of ['enderman', 'piglin', 'zombified_piglin', 'piglin_brute', 'ghast', 'blaze', 'wither_skeleton']) {
      bot.entities.enemy = mob(name, ['enderman', 'piglin', 'zombified_piglin'].includes(name) ? { 15: 4 } : {});
      assert.deepEqual(nearbyThreats(bot, 16).map(t => t.entity.name), [name]);
    }

    for (const guard of [true, false]) {
      for (const hazard of ['void', 'bridge', 'cliff', 'lava', 'flowing_lava', 'fire', 'soul_fire', 'magma_block']) {
        const dim = ['void', 'bridge'].includes(hazard) ? 'the_end' : 'the_nether';
        const f = fixture(dim, guard);
        f.tick();
        assert.ok(f.keys.forward && f.keys.sprint);
        const flat = f.bot.terrain;
        f.bot.terrain = (x, y, z) => {
          if (x !== 1) return flat(x, y);
          if (hazard === 'bridge') return z === 0 ? flat(x, y) : 'air';
          if (hazard === 'void') return 'air';
          if (hazard === 'cliff') return y === 59 ? 'stone' : 'air';
          return y === (hazard.includes('fire') ? 64 : 63) ? hazard : flat(x, y);
        };
        f.entity.isCollidedHorizontally = true;
        assert.equal(shouldJumpAhead(f.bot, f.entity.yaw), false, hazard);
        f.tick();
        assert.ok(!f.keys.forward && !f.keys.jump && !f.keys.sprint && f.bot.goal, hazard);
        assert.equal(f.bot.moves.allowParkour, false);
        assert.equal(f.bot.moves.allowSprinting, false);
        const start = Object.assign(f.entity.position.floored(), { remainingBlocks: 0 });
        const next = f.bot.moves.getNeighbors(start);
        assert.equal(next.some(p => p.x === 1), hazard === 'bridge', hazard + ' safe path');
        assert.ok(next.some(p => p.x === -1), 'can still detour away from ' + hazard);
        assert.deepEqual(f.messages, []);
        f.tick(4600);
        f.tick();
        assert.deepEqual(f.messages, ['/tpa Alice']);
        f.bot.terrain = flat;
        f.tick(3000);
        assert.ok(f.keys.forward && f.keys.jump && !f.bot.goal);
      }
      const gate = fixture('the_end', guard);
      gate.owner.position.x = 75;
      gate.owner.elytraFlying = true;
      gate.tick();
      assert.deepEqual(gate.messages, []);
      gate.owner.elytraFlying = false;
      gate.tick();
      assert.deepEqual(gate.messages, ['/tpa Alice']);
      gate.bot.terrain = (x, y) => x > 70 && y === 63 ? 'end_stone' : 'air';
      gate.drop(60);
      gate.tick();
      assert.deepEqual(gate.messages, ['/tpa Alice', '/tpa Alice'], 'void overrides normal cooldown once');
    }

    const missing = fixture();
    missing.bot.players.Alice.entity = null;
    missing.tick();
    missing.tick();
    assert.deepEqual(missing.messages, ['/tpa Alice']);
    const short = fixture();
    short.stock.push({ name: 'chorus_fruit' });
    short.drop(67);
    assert.equal(short.end.isRescuing(), false);
    const city = fixture();
    city.owner.position.x = 2;
    city.bot.findBlock = ({ matching }) => ({ position: new Vec3(
      matching.includes(registry.blocksByName.end_gateway.id) ? 12 : 2, 63, 4) });
    city.tick();
    city.tick(31000);
    assert.deepEqual(city.marks.map(m => [m.dimension, m.category]), [['the_end','end_city'], ['the_end','end_gateway']]);
    assert.equal(city.messages.length, 1);

    for (const follow of [true, false]) {
      const f = fixture('the_end', true, follow);
      f.bot.terrain = (x, y) => x < 0 && y === 63 ? 'purpur_block' : 'air';
      f.bot.autoEat = { enabled: true, isEating: true, cancelEat() { this.isEating = false; },
        enableAuto() { this.enabled = true; }, disableAuto() { this.enabled = false; } };
      f.entity.effects = { 24: { id: 24, duration: 20 } };
      f.entity.onGround = false;
      f.entity.position.y = 71;
      f.tick();
      assert.ok(f.keys.forward && !f.keys.jump && !f.keys.sprint && f.entity.yaw > 0 && !f.bot.goal);
      assert.ok(!f.bot.autoEat.enabled && !f.bot.autoEat.isEating);
      f.entity.effects = [{ name: 'minecraft:levitation', duration: 5 }];
      f.tick();
      assert.equal(f.messages.length, 1);
      f.entity.effects = {};
      f.entity.position.x = -1.5;
      f.stock.push({ name: 'water_bucket' });
      f.drop(68);
      await flush();
      assert.deepEqual(f.used, []);
      f.drop(66);
      await flush();
      assert.deepEqual(f.used, ['water_bucket']);
      f.stock[0] = { name: 'bucket' };
      f.bot.terrain = (x, y) => y === 64 && x === -2 ? 'water' : y === 63 ? 'purpur_block' : 'air';
      f.entity.isInWater = true;
      f.entity.position.y = 64;
      f.tick();
      await flush();
      assert.deepEqual(f.used, ['water_bucket', 'bucket']);
      f.entity.isInWater = false;
      f.entity.onGround = true;
      f.tick();
      assert.equal(f.end.isRescuing(), false);
      assert.equal(f.bot.autoEat.enabled, true);
      assert.equal(isFollowActive(f.bot), follow);
      if (follow) assert.ok(f.keys.forward);
    }

    for (const dim of ['the_end', 'overworld', 'the_nether']) {
      const f = fixture(dim);
      f.stock.push({ name: 'water_bucket' });
      f.drop(70);
      await flush();
      f.drop(66.5);
      await flush();
      assert.deepEqual(f.used, dim === 'the_nether' ? [] : ['water_bucket']);
    }
    for (const block of ['farmland', 'chest', 'hopper']) {
      const f = fixture();
      f.bot.terrain = (x, y) => y === 63 ? block : 'air';
      f.stock.push({ name: 'water_bucket' });
      f.drop(70);
      await flush();
      f.drop(66);
      await flush();
      assert.deepEqual(f.used, []);
    }
    // A dimension change between the inventory acknowledgement and aiming
    // must cancel the clutch even when the coordinates happen to match.
    const transfer = fixture();
    transfer.stock.push({ name: 'water_bucket' });
    transfer.drop(70);
    await flush();
    transfer.drop(66);
    transfer.bot.game.dimension = 'the_nether';
    await flush();
    assert.deepEqual(transfer.used, []);
    const grazed = fixture();
    grazed.stock.push({ name: 'cooked_beef' });
    grazed.drop(68);
    grazed.entity.onGround = true;
    grazed.entity.position.y = 64;
    grazed.tick();
    grazed.bot.health = 15;
    grazed.tick();
    await flush();
    assert.deepEqual(grazed.used, ['cooked_beef']);
    for (const item of [{ name: 'chorus_fruit' }, { name: 'potion', potionContents: { potion: 'minecraft:slow_falling' } }]) {
      const f = fixture();
      f.stock.push(item);
      f.drop(110);
      await flush();
      f.tick();
      assert.deepEqual(f.used, [item.name]);
    }

    const gap = (x, y) => x >= 7 && y === 63 ? 'end_stone' : 'air';
    const fruit = fixture();
    fruit.bot.terrain = gap;
    fruit.stock.push({ name: 'chorus_fruit' });
    fruit.bot.food = 20;
    fruit.drop(75);
    await flush();
    assert.deepEqual(fruit.used, ['chorus_fruit']);
    fruit.drop(11);
    assert.deepEqual(fruit.messages, ['/tpa Alice']);
    const voidFall = fixture('the_end', true);
    voidFall.bot.terrain = gap;
    voidFall.owner.onGround = false;
    voidFall.drop(75);
    assert.deepEqual(voidFall.messages, []);
    voidFall.owner.onGround = true;
    voidFall.tick();
    voidFall.tick();
    assert.deepEqual(voidFall.messages, ['/tpa Alice']);
    const wings = fixture();
    wings.bot.terrain = (x, y) => x >= 2 && y === 63 ? 'end_stone' : 'air';
    wings.stock.push({ name: 'elytra' }, { name: 'chorus_fruit' });
    wings.drop(75);
    await flush();
    assert.equal(wings.slots[6].name, 'elytra');
    assert.ok(wings.entity.elytraFlying && !wings.used.length && !wings.messages.length);

    for (const guard of [false, true]) {
      const f = fixture('overworld', guard);
      f.stock.push({ name: 'golden_boots' }, { name: 'potion', potionContents: { potionId: 11 } });
      f.bot.game.dimension = 'minecraft:the_nether';
      f.bot.emit('game');
      await flush();
      assert.equal(f.slots[8].name, 'golden_boots');
      f.owner.position.x = 22;
      f.tick();
      assert.ok(f.bot.goal);
      f.entity.isInLava = true;
      f.tick();
      await flush();
      assert.deepEqual(f.used, ['potion']);
      assert.ok(!f.bot.goal && f.keys.forward && f.keys.jump && !f.keys.sprint && f.bot.aim);
      f.entity.effects = [{ name: 'fire_resistance' }];
      f.tick();
      assert.ok(f.keys.jump);
      f.entity.isInLava = false;
      f.tick();
      assert.ok(!f.keys.jump && f.bot.goal);
      f.entity.effects = [];
      f.entity.onFire = true;
      f.tick(6500);
      assert.ok(!f.bot.goal && !f.keys.jump);
      await flush();
      assert.deepEqual(f.used, ['potion', 'potion']);
      f.entity.onFire = false;
      f.tick();
      assert.ok(f.bot.goal);
    }
    return { peaceful: true, followAndGuard: true, landmarks: true, levitation: true,
      landing: true, voidRescue: true, goldAndFire: true };
  } finally {
    Date.now = originalNow;
    for (const stop of cleanups) stop();
  }
}

function checkSwordFollow() {
  for (const smoothEnabled of [true, false]) {
    const target = { username: 'Alice', position: new Vec3(12, 64, 0), heldItem: { name: 'diamond_sword' } };
    const keys = {};
    let goal = null;
    const bot = Object.assign(new EventEmitter(), {
      username: 'GeminiCat', registry: minecraftData('1.21.11'), health: 20, entity: { position: new Vec3(0, 64, 0) },
      players: { Alice: { entity: target } }, blockAt: () => null,
      pathfinder: { setMovements() {}, setGoal(value) { goal = value; } },
      movement: { heuristic: { get: () => null }, getYaw: () => 0 },
      async look() {}, async lookAt() {},
      setControlState(key, value) {
        if (key === 'back') assert.equal(value, false, '主人走近不能让猫猫后退');
        keys[key] = value;
      },
    });
    function tick(x, chasing) {
      target.position.x = x;
      bot.emit('physicsTick');
      assert.equal(Boolean(goal || keys.forward), chasing, 'smooth=' + smoothEnabled + ', x=' + x);
      if (goal) assert.equal(goal.entity, target);
      if (!chasing) assert.ok(!keys.sprint && !keys.jump);
    }
    assert.ok(followMacro(bot, 'Alice', 2, { smoothEnabled }));
    tick(12, true);
    tick(5.4, false);
    tick(5.9, false);
    tick(1, false);
    tick(6.2, true);
    tick(5, false);
    target.heldItem = { name: 'diamond_pickaxe' };
    tick(5, true);
    target.heldItem = { name: 'iron_sword' };
    tick(2, false);
    tick(20, true);
    tick(5, false);
    target.position.y = 68;
    tick(0, true); // 隔层仍需上楼
    target.position.y = 64;
    followMacro(bot, 'Alice', 3, { guard: true, smoothEnabled });
    tick(5, true);
    assert.equal(bot.listenerCount('physicsTick'), 1);
    stopFollowMacro(bot);
    assert.equal(bot.listenerCount('physicsTick'), 0);
    assert.ok(!keys.forward && !goal);
  }
  return { sword: true, approach: true, swap: true, pathfinder: true, guard: true };
}

async function checkRationRequests() {
  const lines = [], emotes = [];
  const actor = Object.assign(new EventEmitter(), {
    username: 'GeminiCat', food: 13, health: 20, entity: { position: new Vec3(0,64,0) },
    chat: line => emotes.push(line),
  });
  let enabled = true;
  // 模拟站定跟随。允许气泡和表情，移动键仍由跟随掌管。
  const body = attachBodyLanguage(actor, { isEnabled: () => enabled, isBusy: () => true });
  const say = text => Boolean(lines.push(text));
  try {
    assert.equal(body.requestRations(() => false), false);
    for (let i = 0; i < 6; i++) {
      enabled = i !== 5;
      actor.food = 13;
      assert.ok(body.requestRations(say));
      assert.equal(body.requestRations(say), false, '连续吃小份不刷屏');
      actor.food = 16;
      await new Promise(resolve => setTimeout(resolve, 390));
    }
    assert.equal(new Set(lines.slice(0,5)).size, 5);
    assert.notEqual(lines[4], lines[5]);
    assert.equal(emotes.length, 5, '关闭肢体语言后仍然有文字');
    assert.ok(emotes.every(text => text === '/geminicat_emote GeminiCat beg 50'));
  } finally {
    body.stop();
  }
  assert.equal(body.requestRations(say), false);
  return { fiveLines: true, beg: true, noSpam: true };
}

async function checkNearbySupply() {
  const state = new BaseStateManager(path.join(tempRoot, 'supply.json'));
  const pos = new Vec3(2,64,0), origin = new Vec3(0,64,0);
  state.upsertSharedChest(pos, { bread: 8 }, { kind: 'barrel' });
  const bread = { name: 'bread', type: 5, count: 8 };
  let items = [bread], bag = [], closed = 0, free = 1, enabled = true, allow = true;
  const bot = {
    entity: { position: origin }, food: 13, registry: minecraftData('1.21.11'),
    inventory: { emptySlotCount: () => free }, util: { inv: { getAllItems: () => bag } },
    autoEat: { enabled: true, opts: { minHunger: 16, bannedFood: [...RATION_EXCLUSIONS] },
      findBestChoices(inv) { return inv.filter(i => !this.opts.bannedFood.includes(i.name)); } },
    _isSharedChestsEnabled: () => enabled,
    blockAt: position => ({ position, name: 'barrel' }), canSeeBlock: () => true,
    async openContainer() {
      return { containerItems: () => items, close() { closed++; },
        async withdraw(type, meta, n) { assert.deepEqual([type, n], [items[0].type, 1]); items[0].count -= n; } };
    },
  };
  const pick = (canWalk = false) => pickNearbySupply(bot, state, { forFood: true, canWalk });
  const use = choice => inspectNearbySupply(bot, state, choice, { forFood: true, allowed: () => allow });
  assert.equal(pickNearbySupply(bot, state), null, '新鲜库存不重复巡检');
  bot.entity.position = new Vec3(11,64,0);
  assert.equal(pick(), null, '跟随中不绕路取食');
  assert.ok(pick(true).walk);
  bot.entity.position = origin;
  for (const change of [
    value => enabled = !value, value => free = value ? 0 : 1, value => bag = value ? [bread] : [],
    value => bot.isTempChestPos = () => value, value => bot.food = value ? 16 : 13,
    value => bot.autoEat.isEating = value, value => bot.autoEat.enabled = !value,
  ]) {
    change(true);
    assert.equal(pick(true), null);
    change(false);
    assert.ok(pick());
  }
  state.setWarehouses([{ world: 'world', dimension: 'the_nether', minX: 1, maxX: 3, minY: 62, maxY: 66, minZ: -1, maxZ: 1 }]);
  assert.equal(pick(), null, '不按另一维度的仓库记忆找口粮');
  state.setWarehouses([]);
  assert.ok(await use(pick()));
  assert.equal(state.getAggregatedChestItems().bread, 7);
  const excluded = ['beef', 'porkchop', 'chicken', 'mutton', 'rabbit', 'cod', 'salmon', 'pufferfish', 'tropical_fish',
    'salmon_bucket', 'golden_apple', 'enchanted_golden_apple', 'rotten_flesh', 'chorus_fruit', 'suspicious_stew'];
  items = excluded.map((name, type) => ({ name, count: 2, type: type + 10 }));
  assert.equal(await use(pick()), false);
  items = [bread];
  state.upsertSharedChest(pos, { bread: bread.count });
  const pending = use(pick());
  allow = false; // 开箱时收到新指令
  assert.equal(await pending, false);
  assert.equal(closed, 3);
  assert.equal(bread.count, 7);
  allow = true;
  items = [];
  assert.equal(await use(pick()), false);
  assert.equal(pick(), null, '历史有货但实际为空，刷新后不再反复打开');
  bag = [{ name: 'salmon' }, { name: 'enchanted_golden_apple' }];
  for (const name of excluded) {
    state.upsertSharedChest(pos, { [name]: 1 });
    assert.equal(pick(), null, name);
  }
  for (const name of ['golden_carrot', 'honey_bottle', 'beetroot_soup', 'mushroom_stew', 'rabbit_stew',
    'dried_kelp', 'cooked_cod', 'cooked_salmon', 'cooked_rabbit', 'glow_berries', 'apple', 'potato']) {
    state.upsertSharedChest(pos, { [name]: 1 });
    assert.ok(pick(), name);
  }
  items = [{ name: 'cooked_beef', type: 7, count: 1, customName: '诺曼慢炖牛肚',
    components: [{ type: 'custom_data', data: { PublicBukkitValues: { 'geminicat:mill_food': 'tripes' } } }] }];
  assert.ok(await use(pick()), '有千年美食组件也可拿');
  bag = [];
  // 使用 Mineflayer 的真实窗口实现跑点击序列。ChestSort 1.3 会把两次点击空槽当作整理。
  const windows = require('prismarine-windows')('1.21.11');
  const Item = require('prismarine-item')('1.21.11');
  bot.registry = minecraftData('1.21.11');
  bot.findBlocks = () => [pos];
  for (const [total, count] of [[6,1], [8,3], [64,32], [64,59]]) {
    const w = windows.createWindow(1, 'minecraft:generic_9x3', 'barrel', 27);
    w.updateSlot(0, new Item(bot.registry.itemsByName.bread.id, total));
    w.updateSlot(3, new Item(bot.registry.itemsByName.raw_iron.id, 8));
    let emptyClicks = 0;
    w.close = () => { bot.currentWindow = null; };
    bot.openContainer = async () => (bot.currentWindow = w);
    bot.clickWindow = async (slot, mouseButton, mode) => {
      if (!w.slots[slot]) emptyClicks++;
      w.acceptClick({ slot, mouseButton, mode, item: w.slots[slot] });
    };
    const result = await withdrawMacro(bot, { baseState: state, item: 'bread', count });
    assert.equal(result.withdrawn, count);
    assert.equal(emptyClicks, 1);
    assert.equal(w.slots[0].count, total - count);
    assert.equal(w.slots[3].count, 8);
    assert.equal(w.slots[w.inventoryStart].count, count);
    assert.ok(!w.selectedItem && !bot.currentWindow);
  }
  return { splitStack: true, singleServing: true, passiveFollow: true, specialFood: true, cancel: true };
}

async function checkWarehousePriority() {
  const root = fs.mkdtempSync(path.join(tempRoot, 'warehouse-priority-'));
  const buildingsPath = path.join(root, 'village_buildings.json');
  const catalogPath = path.join(root, 'catalog.json');
  const statePath = path.join(root, 'base_state.json');
  const id = 'geminicat_warehouse', anchor = { x: 40, y: 64, z: 0 };
  const old = new Vec3(1,64,0), hall = new Vec3(40,64,0), wood = new Vec3(42,64,0);
  const blocks = [{ x:0, y:0, z:0, name:'barrel' }, { x:2, y:0, z:0, name:'chest' }];
  fs.writeFileSync(catalogPath, JSON.stringify([{ id, name: '共享大仓库', blocks }]));
  fs.writeFileSync(buildingsPath, JSON.stringify({ buildings: [], activeJob: {
    id, anchor, level:0, facing:'north', phase:'pass2', world:'world', completedKeys: [],
  } }));
  let baseState = new BaseStateManager(statePath);
  baseState.registerSharedChest(old);
  baseState.setChestCategory(old, '矿石');
  const bag = [], opened = [], full = new Set();
  let emptyOutside = false;
  const ore = () => ({ name: 'raw_iron', type: 1, count: 5 });
  const cells = new Map([[old.x, 'chest']]);
  const bot = Object.assign(new EventEmitter(), {
    registry: minecraftData('1.21.11'), game: { dimension: 'overworld' }, entity: {},
    inventory: { items: () => [...bag] },
    chat(cmd) {
      const m = cmd.match(/run minecraft:setblock (\d+) 64 0 minecraft:(chest|barrel)/);
      if (m) cells.set(Number(m[1]), m[2]);
    },
    findBlocks: () => [old], // local search cannot see the warehouse
    blockAt(position) {
      const name = position.y === 64 && position.z === 0 && cells.get(position.x) || 'air';
      return { position, name, boundingBox: name === 'air' ? 'empty' : 'block' };
    },
    canSeeBlock: () => true,
    pathfinder: { setMovements() {}, async goto(goal) {
      bot.entity.position = new Vec3(goal.x,goal.y,goal.z).offset(0,0,1);
    } },
    async openContainer({position}) {
      opened.push(position.x);
      return {
        containerItems: () => emptyOutside && position.x === old.x ? [] : [ore()],
        async deposit(type) {
          if (full.has(position.x)) throw new Error('full');
          bag.splice(bag.findIndex(i => i.type === type), 1);
        },
        async withdraw(type, meta, count) { assert.equal(count,3); },
        close() {},
      };
    },
  });
  const load = () => createMillenaireBuilder({ bot, baseState, buildingsPath, catalogPath,
    marvelBlueprintPath: root + '/none', customBlueprintsDir: root + '/none', getStepDelayMs: () => 0 });
  const result = await load().resumeBuild();
  assert.ok(result.ok, result.message);
  assert.equal(baseState.getSharedChests()[0].x, hall.x);
  baseState = new BaseStateManager(statePath);
  assert.ok(baseState.isWarehouseChest(wood));
  baseState = new BaseStateManager(path.join(root, 'rebuilt.json'));
  baseState.registerSharedChest(old);
  baseState.setChestCategory(old, '矿石');
  load();
  assert.ok(baseState.isWarehouseChest(hall));
  assert.equal(baseState.pickStaleSharedChest().x, hall.x);
  const door = new Vec3(41,64,0);
  let doorOpen = false, pushes = 0, crossings = 0;
  bot.canSeeBlock = b => b.position.x !== hall.x || crossings > 0;
  const originalBlockAt = bot.blockAt;
  bot.blockAt = p => p.equals(hall.offset(0,-1,1)) ? { name:'stone', position:p, boundingBox:'block' }
    : p.x === door.x && !p.z && [64,65].includes(p.y)
    ? { name:'oak_door', position:p, boundingBox:'block', shapes:[[0,0,0,1,1,0.1875]],
        getProperties: () => ({ half:p.y === 64 ? 'lower' : 'upper', open:doorOpen }) }
    : originalBlockAt(p);
  bot.findBlocks = ({matching}) => matching.includes(bot.registry.blocksByName.oak_door.id) ? [door] : [old];
  bot.activateBlock = async block => {
    assert.ok(block.position.equals(door) && bot.entity.position.distanceTo(door) <= 2.5);
    pushes++;
    setTimeout(() => { doorOpen = true; }, 25);
  };
  const goto = bot.pathfinder.goto;
  bot.pathfinder.setMovements = m => { bot.pathfinder.movements = m; };
  bot.pathfinder.goto = async goal => {
    if (goal.x === door.x) {
      bot.entity.position = door.offset(0,0,-1);
      return;
    }
    if (goal.x === hall.x && !doorOpen) throw new Error('closed door');
    if (goal.x === hall.x && !crossings) {
      for (const dy of [0,1]) {
        const b = bot.pathfinder.movements.getBlock(door,0,dy,0);
        assert.ok(b.safe && !b.physical && !b.openable);
      }
      crossings++;
    }
    await goto(goal);
  };
  const reset = () => {
    bot.entity.position = new Vec3(0,64,0);
    opened.length = 0;
  };
  reset();
  bag.push(ore());
  assert.equal((await depositMacro(bot, {baseState})).deposited,5);
  assert.deepEqual(opened,[40]);
  assert.deepEqual([pushes, crossings], [1, 1]);
  bot.blockAt = originalBlockAt;
  bot.pathfinder.goto = goto;
  reset();
  baseState.setChestCategory(hall, '矿石');
  baseState.setChestCategory(wood, '木材');
  bag.push(ore(), { type:2, name:'oak_log', count:2 });
  assert.equal((await depositMacro(bot, {baseState})).deposited,7);
  assert.deepEqual(opened,[40,42]);
  reset();
  assert.equal((await withdrawMacro(bot, {baseState, item:'raw_iron', count:3})).withdrawn,3);
  assert.deepEqual(opened,[40]);
  reset();
  baseState.upsertSharedChest(old, { raw_iron: 5 });
  assert.equal((await withdrawMacro(bot, {baseState, item:'raw_iron', count:3})).withdrawn,3);
  assert.deepEqual(opened,[hall.x], '已有共享大仓库时，两边都有优先从大仓库取');
  reset();
  baseState.upsertSharedChest(hall, {});
  baseState.upsertSharedChest(wood, {});
  assert.equal((await withdrawMacro(bot, {baseState, item:'raw_iron', count:3})).withdrawn,3);
  assert.ok(opened.includes(old.x), '大仓库无货时回退到低优先级散箱');
  reset();
  baseState.upsertSharedChest(hall, { raw_iron: 5 });
  reset();
  full.add(hall.x);
  full.add(wood.x);
  bag.push(ore());
  assert.equal((await depositMacro(bot, {baseState})).deposited,5);
  assert.equal(opened.at(-1),old.x);
  assert.ok(opened.includes(hall.x) && opened.includes(wood.x));
  assert.match((await depositMacro(bot, {baseState})).message, /没有多余/);
  full.add(old.x);
  bag.push(ore());
  assert.match((await depositMacro(bot, {baseState})).message, /东西还在我包里/);
  assert.equal(bag[0].count, 5);
  return { completion: true, restart: true, remoteBarrel: true, categories: true, withdraw: true, fullFallback: true };
}

async function checkCategorizedChestsAndGear() {
  // 1. Item category classification & chest auto-inference
  assert.equal(classifyItemCategory('raw_iron'), 'ores');
  assert.equal(classifyItemCategory('diamond'), 'ores');
  assert.equal(classifyItemCategory('oak_log'), 'wood');
  assert.equal(classifyItemCategory('wheat'), 'crops');
  assert.equal(classifyItemCategory('enchanted_book'), 'books_gear');
  assert.equal(classifyItemCategory('cobblestone'), 'blocks');
  assert.equal(inferChestCategory({ oak_log: 32, spruce_log: 16, cobblestone: 4 }), 'wood');

  const tmpDir = fs.mkdtempSync(path.join(tempRoot, 'geminicat-warehouse-'));
  try {
    const bs = new BaseStateManager(path.join(tmpDir, 'base_state.json'));
    const oreChestPos = new Vec3(2, 64, 0);
    const woodChestPos = new Vec3(-2, 64, 0);
    bs.upsertSharedChest(oreChestPos);
    bs.upsertSharedChest(woodChestPos);
    bs.setChestCategory(oreChestPos, '矿石');
    bs.setChestCategory(woodChestPos, '木材');
    assert.equal(bs.getChestEffectiveCategory(oreChestPos), 'ores');
    assert.equal(bs.getChestEffectiveCategory(woodChestPos), 'wood');

    // Category-first depositMacro routing verification
    const depositedLog = [];
    const bag = [
      { type: 1, name: 'raw_iron', count: 12 },
      { type: 2, name: 'oak_log', count: 16 },
    ];
    const mockBot = {
      entity: { position: new Vec3(0, 64, 0) },
      registry: {
        blocksByName: { chest: { id: 54 }, barrel: { id: 55 } },
      },
      findBlocks: () => [oreChestPos, woodChestPos],
      blockAt: (p) => {
        const isChest = p.equals(oreChestPos) || p.equals(woodChestPos);
        return { name: isChest ? 'chest' : 'air', boundingBox: isChest ? 'block' : 'empty', position: p };
      },
      inventory: { items: () => [...bag] },
      openContainer: async (blk) => {
        const chestTag = blk.position.equals(oreChestPos) ? 'ores_chest' : 'wood_chest';
        return {
          containerItems: () => [],
          deposit: async (type, _meta, count) => {
            const idx = bag.findIndex((x) => x.type === type);
            if (idx >= 0) {
              depositedLog.push({ chestTag, item: bag[idx].name, count });
              bag.splice(idx, 1);
            }
          },
          close: () => {},
        };
      },
    };
    const depRes = await depositMacro(mockBot, { radius: 16, baseState: bs });
    assert.equal(depRes.ok, true);
    assert.equal(depRes.deposited, 28);
    assert.ok(depositedLog.some((e) => e.chestTag === 'ores_chest' && e.item === 'raw_iron'));
    assert.ok(depositedLog.some((e) => e.chestTag === 'wood_chest' && e.item === 'oak_log'));

    // 2. Nether landmark 4-arg dimension persistence
    const sm = new StructuredMemoryManager(
      path.join(tmpDir, 'structured_memory.json'),
      path.join(tmpDir, 'memory.json')
    );
    const netherLm = sm.addLandmark('下界要塞(10,20)', { x: 10, y: 60, z: 20 }, 'fortress', 'the_nether');
    assert.equal(netherLm.dimension, 'the_nether');

    // 3. Millenaire cultural gear catalog, matching & /millgear dispatch
    const gearItems = getGearCatalog();
    const armorSets = getArmorSetsCatalog();
    assert.ok(gearItems.length >= 49, `Expected >=49 gear items, got ${gearItems.length}`);
    assert.ok(armorSets.length >= 7, `Expected >=7 armor sets, got ${armorSets.length}`);
    assert.equal(matchGearByQuery('诺曼骑士甲')?.arg, 'norman');
    assert.equal(matchGearByQuery('武士红甲')?.arg, 'japanese_red');
    assert.equal(matchGearByQuery('和风太刀')?.arg, 'japanese_tachi');
    assert.equal(matchGearByQuery('inuit_trident')?.arg, 'inuittrident');

    const sentChats = [];
    let receipt = '§6[MillGear] §aOK: 拜占庭盔甲 x1 -> OwnerPlayer (已放入背包)';
    const mockGearBot = Object.assign(new EventEmitter(), {
      players: { OwnerPlayer: { username: 'OwnerPlayer' } },
      username: 'GeminiCat',
      entity: { position: new Vec3(0, 64, 0) },
      inventory: { items: () => [] },
      chat(msg) {
        sentChats.push(msg);
        if (msg.startsWith('/millgear ')) this.emit('messagestr', receipt);
      },
    });
    const gRes = await giftMillenaireGear(mockGearBot, {
      query: '拜占庭盔甲',
      targetName: 'OwnerPlayer',
      forBot: false,
      say: () => {},
    });
    assert.equal(gRes.ok, true);
    assert.equal(gRes.status, 'delivered');
    const sendGear = () => giftMillenaireGear(mockGearBot, { query: '拜占庭盔甲', targetName: 'OwnerPlayer' });
    receipt = '[MillGear] OK_DROPPED: 拜占庭盔甲 x1 -> OwnerPlayer (背包已满，掉落于脚下 4 件)';
    const dropped = await sendGear();
    assert.equal(dropped.status, 'dropped');
    assert.match(dropped.message, /掉在脚边/);
    assert.match(dropped.serverMessage, /掉落于脚下 4 件/);
    receipt = '[MillGear] FAILED: partial_delivery | 向 OwnerPlayer 交付未完全成功';
    const failed = await sendGear();
    assert.equal(failed.ok, false);
    assert.equal(failed.reason, 'partial_delivery');
    receipt = '[千年装备] 已发放 拜占庭盔甲 x1 给 OwnerPlayer。';
    assert.equal((await sendGear()).confirmed, true);
    assert.equal(mockGearBot.listenerCount('messagestr'), 0);
    assert.equal(gRes.gearArg, 'byzantine');
    assert.ok(sentChats.some((c) => c === '/millgear OwnerPlayer byzantine 1'));

    return {
      ok: true,
      gearCount: gearItems.length,
      armorSetCount: armorSets.length,
      categorizedDeposits: depositedLog.length,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function runNodeProbe(source, env = {}) {
  // The continuous-work probe exceeds the Windows command line length limit.
  const file = path.join(tempRoot, 'probe.mjs');
  fs.writeFileSync(file, source);
  const stdin = fs.openSync(file, 'r');
  try {
    return runCheck(process.execPath, ['--input-type=module', '-'], {
      stdin, cwd: BOT_ROOT, env: { ...process.env, ...env },
    });
  } finally {
    fs.closeSync(stdin);
  }
}

async function checkRuntimeIsolation() {
  const custom = path.join(dataDir, 'blueprints');
  fs.mkdirSync(custom);
  fs.writeFileSync(path.join(custom, 'fixture.json'), JSON.stringify({
    id: 'audit_fixture', blocks: [{ name: 'stone' }],
  }));
  const hasFixture = builder => builder.getCatalogSummaries().some(bp => bp.id === 'audit_fixture');
  const buildingsPath = path.join(dataDir, 'village_buildings.json');
  assert.ok(hasFixture(createMillenaireBuilder({ buildingsPath })));
  assert.ok(!hasFixture(createMillenaireBuilder({ buildingsPath, customBlueprintsDir: path.join(tempRoot, 'other') })));
  fs.unlinkSync(path.join(custom, 'fixture.json'));

  const render = await renderFirstPersonPng({
    entity: { position: new Vec3(0, 64, 0) }, entities: {}, blockAt: () => null,
  }, { width: 160, height: 90 });
  assert.equal(render.path, path.join(dataDir, 'last_vision.png'));

  // Simulate conflicting file settings. The process environment must win on every reload.
  fs.writeFileSync(process.env.COMPANION_ENV_FILE, 'DATA_DIR=wrong\nPANEL_PORT=1\nBOT_CONTROL_PORT=1\n');
  const panel = runNodeProbe(`
    import http from 'node:http';
    import fs from 'node:fs';
    import assert from 'node:assert/strict';
    const listen = http.Server.prototype.listen;
    http.Server.prototype.listen = function(port, host) {
      assert.equal(port, 18781);
      return listen.call(this, 0, host, async () => {
        const res = await fetch('http://127.0.0.1:' + this.address().port + '/api/last_vision.png');
        assert.equal(res.status, 200);
        assert.deepEqual(Buffer.from(await res.arrayBuffer()), fs.readFileSync(process.env.EXPECTED_PNG));
        for (const action of ['start_build','build_new','upgrade_nearest','build_marvel','demolition_receipt']) {
          const blocked = await fetch('http://127.0.0.1:' + this.address().port + '/api/control', {
            method:'POST', body:JSON.stringify({ action:'wand_action', wandPayload:{ action } }),
          });
          assert.equal(blocked.status,400);
          assert.equal((await blocked.json()).ok,false);
        }
        this.close();
      });
    };
    await import('../panel/server.js');
  `, { PANEL_PORT: '18781', EXPECTED_PNG: render.path });
  assert.equal(panel.status, 0, panel.stderr);
  return { customBlueprints: true, visionAndPanel: true, envOverrides: true };
}

async function checkBotLifecycle() {
  const file = path.join(dataDir, 'running_pids.json');
  const previous = '\uFEFF' + JSON.stringify({ gatekeeper: 123, bot: 456 });
  fs.writeFileSync(file, previous);
  const occupied = http.createServer();
  await new Promise(resolve => occupied.listen(0, '127.0.0.1', resolve));
  const env = { BOT_CONTROL_PORT: String(occupied.address().port), MC_PORT: '25566', MC_HOST: '127.0.0.1' };
  // Exercise the real control server and exit hooks. Never open a Minecraft connection.
  const probe = `
    import mineflayer from 'mineflayer';
    import fs from 'node:fs';
    import path from 'node:path';
    import assert from 'node:assert/strict';
    mineflayer.createBot = opts => {
      console.log('MC_CREATE_CALLED');
      const file = path.join(process.env.DATA_DIR, 'running_pids.json');
      const records = JSON.parse(fs.readFileSync(file, 'utf8'));
      assert.equal(records.bot, process.pid);
      assert.equal(records.botPort, Number(process.env.BOT_CONTROL_PORT));
      assert.equal(records.gatekeeper, 123);
      assert.equal(opts.port, 25566);
      if (process.env.TEST_REPLACED === 'yes') {
        fs.writeFileSync(file, JSON.stringify({ ...records, bot: 789 }));
      }
      process.exit(0);
    };
    await import('./src/index.js');
  `;
  try {
    const conflict = runNodeProbe(probe, env);
    assert.equal(conflict.status, 1, conflict.stderr);
    assert.match(conflict.stderr, /EADDRINUSE/);
    assert.doesNotMatch(conflict.stdout, /MC_CREATE_CALLED/);
    assert.equal(fs.readFileSync(file, 'utf8'), previous);
  } finally {
    await new Promise(resolve => occupied.close(resolve));
  }
  for (const replaced of ['no', 'yes']) {
    const started = runNodeProbe(probe, { ...env, TEST_REPLACED: replaced });
    assert.equal(started.status, 0, started.stderr);
    assert.match(started.stdout, /MC_CREATE_CALLED/);
    const records = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(records.gatekeeper, 123);
    assert.equal(records.bot, replaced === 'yes' ? 789 : undefined);
  }
  assert.ok(fs.existsSync(path.join(dataDir, 'bot.log')));
  return { occupiedPortBlocksLogin: true, pidBom: true, ownPidCleanup: true, successorPreserved: true };
}

async function checkConstructionSafety() {
  const root = fs.mkdtempSync(path.join(tempRoot, 'audit71-'));
  const catalogPath = path.join(root, 'catalog.json');
  const marvelBlueprintPath = path.join(root, 'marvel.json');
  const blocks = Array.from({ length: 100 }, (_, i) => ({ name: 'stone', x: i % 10, y: 0, z: Math.floor(i / 10) }));
  const small = { id: 'hut', levels: [{ level: 0, blocks }, { level: 1, blocks: [{ name: 'bricks' }] }] };
  fs.writeFileSync(catalogPath, JSON.stringify([small, {
    id: 'paired', blocks: [
      { name: 'oak_door', props: { facing: 'north', half: 'lower' } },
      { name: 'oak_door', y: 1, props: { facing: 'north', half: 'upper' } },
      { name: 'red_bed', x: 1, props: { facing: 'east', part: 'foot' } },
      { name: 'red_bed', x: 2, props: { facing: 'east', part: 'head' } },
    ],
  }]));
  fs.writeFileSync(marvelBlueprintPath, JSON.stringify({ ...small, id: 'norman_notre_dame' }));
  const buildingsPath = path.join(root, 'buildings.json');
  const anchor = { x: 0, y: 64, z: 0 };
  const fixture = { id: 'hut@0,64,0', blueprintId: 'hut', name: 'hut', anchor, width: 10, height: 1, depth: 10, level: 0, facing: 'north' };
  const writes = [], regions = [], landmarks = [], cells = new Map();
  const key = p => [p.x,p.y,p.z].join(',');
  let failAt = 0, attempts = 0, missing = '', preview = 0;
  const bot = {
    entity: {}, game: { dimension: 'overworld' },
    blockAt(p) {
      if (key(p) === missing) return null;
      const name = cells.get(key(p)) || (p.y < 64 ? 'dirt' : 'air');
      return { name, position: p, boundingBox: name === 'air' ? 'empty' : 'block' };
    },
    chat(cmd) {
      writes.push(cmd);
      const m = cmd.match(/run minecraft:setblock (-?\d+) (-?\d+) (-?\d+) minecraft:(\w+)/);
      if (m && ++attempts !== failAt) cells.set(m.slice(1,4).join(','), m[4]);
    },
  };
  let completedBy;
  const options = { bot, catalogPath, buildingsPath, marvelBlueprintPath,
    onBuildComplete: ({ initiator }) => { completedBy = initiator; }, getStepDelayMs: () => 0,
    onRegionChange: (...args) => regions.push(args), structuredMemory: { removeLandmark: lm => landmarks.push(lm) } };
  const reload = () => createMillenaireBuilder(options);
  function reset(buildings = [], activeJob = null) {
    writes.length = regions.length = attempts = failAt = 0;
    cells.clear();
    missing = '';
    fs.writeFileSync(buildingsPath, JSON.stringify({ buildings, activeJob }));
    return reload();
  }
  const request = (x = 0) => ({
    action: 'build_new', blueprintId: 'hut', world: 'world', player: 'Owner', facing: 'north', lookDir: 'south',
    wandAuthorized: true, previewAt: Date.now(), previewId: String(++preview), anchor: { ...anchor, x },
    clickedPos: { x: x + 5, y: 65, z: -1 }, box: { minX: x, maxX: x+9, minY:64, maxY:64, minZ:0, maxZ:9 },
  });
  const accept = async (builder, req) => {
    const registered = await builder.registerPreview(req);
    return registered.ok ? builder.startBuild(req) : registered;
  };
  // AUD-01, AUD-07. No defaults, click drift, implicit upgrades or stale confirmations.
  let builder = reset();
  assert.equal((await builder.startBuild(request())).ok, false);
  for (const invalid of [{ blueprintId: 'hu' }, { anchor: null }, { box: null }, { clickedPos: null },
    { world: null }, { previewAt: Date.now()-12001 }, { facing: '' }, { action: 'build_or_upgrade' }]) {
    assert.equal((await accept(builder, { ...request(), ...invalid })).ok, false);
  }
  const drift = request();
  assert.ok((await builder.registerPreview(drift)).ok);
  assert.equal((await builder.startBuild({ ...drift, anchor: { ...anchor, x:1 } })).ok, false);
  assert.equal(writes.length + regions.length, 0);
  for (const distance of [0,1,2,3,4]) {
    builder = reset([fixture]);
    const result = await accept(builder, request(9+distance));
    assert.equal(result.ok, distance > 0, result.message);
    if (distance) assert.equal(JSON.parse(fs.readFileSync(buildingsPath)).activeJob.isUpgrade, false);
  }
  builder = reset([fixture]);
  const upgrade = { ...request(), action:'upgrade_building', clickedPos: anchor, buildingId: fixture.id };
  assert.equal((await accept(builder, { ...upgrade, buildingId:'stale' })).ok, false);
  cells.set('0,64,0','diamond_block');
  assert.ok((await accept(builder, upgrade)).ok);
  assert.equal(builder.getStatus().activeJob.level, 1);
  assert.ok((await builder.resumeBuild()).ok);
  assert.equal(cells.get('0,64,0'), 'bricks');

  // AUD-02. Full footprint, unloaded cells, and both halves of paired placements.
  builder = reset();
  for (const name of ['chest','barrel','red_shulker_box','blast_furnace','hopper']) {
    cells.set('9,64,9',name);
    const result = await accept(builder, request());
    assert.equal(result.reason, 'protected_block');
    assert.match(result.message, /9,64,9/);
  }
  cells.clear();
  missing = '9,64,9';
  assert.equal((await accept(builder, request())).reason, 'unloaded');
  assert.equal(writes.length, 0);
  for (const pos of ['0,65,0','2,64,0']) {
    builder = reset();
    const paired = { ...request(), blueprintId:'paired', clickedPos:{ x:1,y:65,z:-1 },
      box:{ minX:0,maxX:2,minY:64,maxY:65,minZ:0,maxZ:0 } };
    const result = await accept(builder, paired);
    assert.ok(result.ok,result.message);
    cells.set(pos,'chest');
    assert.equal((await builder.resumeBuild()).ok, false);
    assert.equal(writes.length, 0);
  }

  // Inject a container after scanning, during physical preparation.
  builder = reset();
  assert.ok((await accept(builder, request())).ok);
  bot.lookAt = async () => cells.set('0,64,0','barrel');
  assert.equal((await builder.resumeBuild()).reason,'repair');
  assert.equal(builder.getStatus().activeJob.placed,0);
  assert.ok(!writes.some(cmd => cmd.includes('setblock')));
  delete bot.lookAt;

  // AUD-03. The Bot cannot mutate crate contents. Only Paper can acknowledge ownership and cleanup.
  const java = fs.readFileSync(path.join(PROJECT_ROOT, 'paper_plugin_wand/src/main/java/com/geminicat/wand/GeminiVillageWandPlugin.java'), 'utf8');
  const crate = java.slice(java.indexOf('private void handleConstructionCrate'),java.indexOf('private boolean handleMillProtectCommand'));
  assert.match(crate, /owner\.equals\(crate\.getPersistentDataContainer/);
  assert.match(crate, /job\.equals\(stack\.getPersistentDataContainer[^\n]+\) \{\s*inv\.setItem\(slot, null\)/);
  assert.match(crate, /if \(inv\.isEmpty\(\)\) \{\s*block\.setType\(Material\.AIR/);
  assert.doesNotMatch(crate, /\.clear\(/);
  const demolition = java.slice(java.indexOf('private void demolishAreaToGrass'),java.indexOf('private void renderBoundingParticles'));
  assert.doesNotMatch(demolition, /getNearbyEntities|maxY\(\)\s*\+|dropItem/);
  assert.match(demolition, /!holder\.getInventory\(\)\.isEmpty/);
  const tc = { primary: anchor, world:'world', dimension:'overworld', jobId:'box-job', placedByJob:true };
  for (const result of ['private','replaced']) {
    builder = reset([], { id:'hut', jobId:tc.jobId, anchor, tempChest:tc, dimension:'overworld' });
    bot.isTempChestPos = builder.isTempChestPos;
    bot.registry = { blocksByName: { barrel:{ id:1 } } };
    bot.findBlocks = () => [new Vec3(0,64,0)];
    assert.equal((await depositMacro(bot)).reason, 'no_chest');
    bot.game.dimension = 'the_nether';
    assert.equal(builder.isTempChestPos(anchor), false);
    await builder.cancelBuild();
    bot.game.dimension = 'overworld';
    missing = key(anchor);
    builder = reload();
    builder.retryChestCleanup();
    assert.equal(writes.length, 0);
    missing = '';
    builder.retryChestCleanup();
    assert.deepEqual(writes, ['/millprotect crate cleanup box-job world 0 64 0']);
    assert.ok(builder.confirmChestCleanup({ ...tc, result }).ok);
    assert.equal(reload().isTempChestPos(anchor), false);
  }

  // AUD-04. Lost prepare response, restart, unload, stale receipt, duplicate delivery.
  builder = reset([fixture]);
  const target = { buildingId:fixture.id, world:'world' };
  assert.equal((await builder.removeBuilding({ ...target, buildingId:'missing', targetPos:anchor })).ok, false);
  const blocked = createMillenaireBuilder({ ...options, baseState:{ getSharedChests: () => [{ ...anchor, items:{ diamond:1 } }] } });
  assert.equal((await blocked.removeBuilding(target)).reason, 'non_empty_containers');
  const first = await builder.removeBuilding(target);
  assert.equal(first.bounds.maxY, 64);
  builder = reload();
  assert.equal(builder.getStatus().buildings[0].status, 'demolishing');
  assert.deepEqual(await builder.removeBuilding(target), first);
  assert.equal(builder.confirmDemolition({ ...first, completed:false, message:'world unloaded' }).ok, false);
  const retry = await builder.removeBuilding(target);
  assert.equal(builder.confirmDemolition({ ...first, completed:true }).ok, false);
  assert.equal(reload().getStatus().buildings.length, 1);
  assert.equal(landmarks.length + writes.length, 0);
  for (let i=0; i<2; i++) assert.ok(reload().confirmDemolition({ ...retry, completed:true }).ok);
  assert.equal(landmarks.length, 1);
  assert.equal(reload().getStatus().buildings.length, 0);

  // AUD-05. Acceptance must survive lost HTTP response, reload, pause and duplicate clicks.
  builder = reset();
  const marvel = { ...request(), action:'build_marvel', blueprintId:'norman_notre_dame', marvelWandAuthorized:true };
  bot.game.dimension = 'the_nether';
  assert.equal((await accept(builder, marvel)).reason,'wrong_dimension');
  bot.game.dimension = 'overworld';
  fs.renameSync(buildingsPath, buildingsPath + '.old');
  fs.mkdirSync(buildingsPath);
  assert.equal((await accept(builder, marvel)).reason, 'persistence_failed');
  fs.rmdirSync(buildingsPath);
  assert.equal(regions.length,0);
  const accepted = await accept(builder, marvel);
  assert.ok(accepted.accepted && accepted.jobId);
  assert.equal((await builder.startBuild(marvel)).ok,false);
  assert.equal(regions[0][0].temporary,true);
  builder = reload();
  builder.pauseBuild();
  assert.equal((await accept(builder, request())).reason,'job_conflict');
  assert.equal(reload().getStatus().activeJob.jobId,accepted.jobId);
  assert.ok((await builder.cancelBuild()).cancelled);
  assert.deepEqual(regions.at(-1), [null, accepted.jobId]);
  assert.equal(writes.at(-1), '/millprotect refund ' + accepted.jobId);
  assert.equal(reload().getStatus().activeJob, null);
  builder = reset();
  const normal = await accept(builder, request());
  await builder.cancelBuild();
  assert.deepEqual(regions.at(-1),[null, normal.jobId]);

  // AUD-08. A lost packet is replayed in the same job, including the last block.
  for (const nth of [10,32,100]) {
    builder = reset();
    failAt = nth;
    completedBy = null;
    assert.ok((await accept(builder, { ...request(), player: 'Friend' })).accepted);
    const built = await builder.resumeBuild();
    assert.ok(built.ok, built.message);
    assert.equal(built.stats.placementWarnings ?? 0, 0);
    assert.equal(completedBy, 'Friend');
    assert.equal(cells.size,100);
    assert.equal(attempts,101);
  }
  const chat = bot.chat;
  for (const persistent of [false, true]) {
    builder = reset();
    assert.ok((await accept(builder,request())).ok);
    bot.chat = cmd => {
      chat(cmd);
      if (persistent || attempts === 100) cells.delete('0,64,0');
    };
    const built = await builder.resumeBuild();
    bot.chat = chat;
    assert.ok(built.ok, built.message);
    assert.equal(built.stats.placementWarnings ?? 0, persistent ? 1 : 0);
    assert.equal(attempts, persistent ? 102 : 101);
    assert.equal(cells.size, persistent ? 99 : 100);
    assert.equal(reload().getStatus().activeJob, null);
    assert.equal(reload().getStatus().buildings.length, 1);
  }
  return { preview:true, protectedCells:true, crateIsolation:true, demolitionReceipts:true,
    marvelRecovery:true, placementRetries:[10,32,100], selectionDistances:[0,1,2,3,4] };
}

function checkWindowsLaunchers() {
  if (process.platform !== 'win32') return { skipped: true };
  const root = path.join(tempRoot, 'mock repo');
  fs.mkdirSync(root);
  for (const name of ['start_all', 'start_bot', 'launch_everything', 'stop_everything', 'update']) {
    fs.copyFileSync(path.join(PROJECT_ROOT, name + '.ps1'), path.join(root, name + '.ps1'));
  }
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    foreach ($file in Get-ChildItem -Filter '*.ps1') {
      $errors = $null
      $null = [Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$null, [ref]$errors)
      if ($errors) { throw $errors[0] }
    }
    # Load just the real shutdown functions. No service discovery, process termination or sockets.
    $source = [IO.File]::ReadAllText((Join-Path $PWD 'stop_everything.ps1'))
    $code = $source.Substring($source.IndexOf('function Set-ShutdownStage'), $source.IndexOf('function Stop-RecordedService') - $source.IndexOf('function Set-ShutdownStage'))
    . ([scriptblock]::Create($code))
    $java = [pscustomobject]@{ ExitCode=0; Exits=$true }
    $java | Add-Member ScriptMethod WaitForExit { param($ms) return $this.Exits -and $ms -ge 120000 }
    function Test-ShutdownFixture($delay, $reply, $exitExpected, $success) {
        $java.Exits = $exitExpected
        $stream = [IO.MemoryStream]::new()
        $out = [IO.MemoryStream]::new()
        $mock = [IO.BinaryWriter]::new($stream)
        Send-RconPacket $mock 1 2 ''
        if ($null -ne $reply) { Send-RconPacket $mock 2 0 $reply }
        $stream.Position = 0
        $reader = [IO.BinaryReader]::new($stream)
        $writer = [IO.BinaryWriter]::new($out)
        $script:elapsed = 0
        $script:stage = ''
        $ok = $false
        try {
            Invoke-PaperShutdown $reader $writer 'fixture' $java
            $ok = $true
        } catch { if ($success) { throw } }
        $commands = [Text.Encoding]::UTF8.GetString($out.ToArray())
        if ($ok -ne $success -or ($ok -and $script:stage -ne 'paper_exited')) { throw "unexpected shutdown result $delay" }
        if (($commands.Contains('stop')) -ne ($reply -eq 'Saved the game')) { throw 'unconfirmed save allowed stop' }
        if ($reply -and $script:elapsed -ne $delay) { throw 'save wait bypassed' }
    }
    $realRead = (Get-Command Read-RconReply).ScriptBlock
    function Read-RconReply($Reader, $Id, $Type) {
        if ($Id -eq 2) {
            if ($script:stage -ne 'waiting_save') { throw 'wrong stage' }
            $script:elapsed += $delay
        }
        & $realRead $Reader $Id $Type
    }
    foreach ($seconds in @(5,30,120)) { Test-ShutdownFixture $seconds 'Saved the game' $true $true }
    Test-ShutdownFixture 180 $null $false $false
    Test-ShutdownFixture 1 'Save failed' $true $false
    Test-ShutdownFixture 30 'Saved the game' $false $false
    # Issue #77: verify Send-RconPacket writes the entire frame in a single Write() call (Paper RconClient single-read semantics)
    Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Collections.Generic;
public class RconFramingTestStream : Stream {
    public readonly List<int> WriteSizes = new List<int>();
    private readonly MemoryStream _buf = new MemoryStream();
    public int MaxReadChunk = 2;
    public override bool CanRead { get { return true; } }
    public override bool CanSeek { get { return true; } }
    public override bool CanWrite { get { return true; } }
    public override long Length { get { return _buf.Length; } }
    public override long Position { get { return _buf.Position; } set { _buf.Position = value; } }
    public override void Flush() {}
    public override int Read(byte[] buffer, int offset, int count) {
        return _buf.Read(buffer, offset, Math.Min(count, MaxReadChunk));
    }
    public override long Seek(long offset, SeekOrigin origin) { return _buf.Seek(offset, origin); }
    public override void SetLength(long value) { _buf.SetLength(value); }
    public override void Write(byte[] buffer, int offset, int count) {
        WriteSizes.Add(count);
        _buf.Write(buffer, offset, count);
    }
}
"@
    $frameStream = [RconFramingTestStream]::new()
    Send-RconPacket $frameStream 7 3 'rcon_secret'
    if ($frameStream.WriteSizes.Count -ne 1 -or $frameStream.WriteSizes[0] -ne (14 + [Text.Encoding]::UTF8.GetByteCount('rcon_secret'))) {
        throw "RCON packet was split across $($frameStream.WriteSizes.Count) writes"
    }
    $frameStream.Position = 0
    $replyText = & $realRead $frameStream 7 3
    if ($replyText -ne 'rcon_secret') { throw "Chunked Read-RconReply mismatch: $replyText" }
    if ($source -match 'Stop-Process.+-Force|taskkill' -or $source -notmatch 'ReceiveTimeout = 180000') { throw 'unsafe timeout' }
    . .\start_all.ps1
    Initialize-CompanionRuntime
    if ($env:BOT_CONTROL_PORT -ne '18768' -or $env:GATEKEEPER_PORT -ne '18767') { throw 'port override' }
    $local = Join-Path $PWD 'paper_server_1.21.11'
    $peer = Join-Path (Split-Path -Parent $PWD) 'paper_server_1.21.11'
    foreach ($dir in @($peer, $local)) {
      New-Item -ItemType Directory -Path $dir | Out-Null
      New-Item -ItemType File -Path (Join-Path $dir 'server.properties') | Out-Null
      if ((Get-CompanionPaperDirectory) -ne $dir) { throw 'layout resolution' }
    }
    $env:PAPER_DIR = $peer
    if ((Get-CompanionPaperDirectory) -ne $peer) { throw 'explicit paper path' }
    $entry = Join-Path $PWD 'bot\src\index.js'
    $self = Get-Process -Id $PID
    Set-CompanionProcessRecord 'bot' $self 18768
    $records = Get-CompanionRecords
    $sample = [pscustomobject]@{ProcessId=$PID; CreationDate=$self.StartTime; Name='node.exe'; CommandLine=('node "' + $entry + '"')}
    if (!(Test-CompanionProcess $records 'bot' $sample 18768 $entry)) { throw 'valid PID rejected' }
    if (Test-CompanionProcess $records 'bot' $sample 18769 $entry) { throw 'wrong port accepted' }
    if (Test-CompanionProcess $records 'bot' $sample 18768 ($entry + '.other')) { throw 'wrong entry accepted' }
    $sample.CreationDate = $self.StartTime.AddSeconds(30)
    if (Test-CompanionProcess $records 'bot' $sample 18768 $entry) { throw 'reused PID accepted' }
    Set-CompanionProcessRecord 'gatekeeper' $self 18767
    Clear-CompanionProcessRecord 'bot' $PID 18769
    if ((Get-CompanionRecords).bot -ne $PID) { throw 'other port cleared' }
    Clear-CompanionProcessRecord 'bot' $PID 18768
    if ((Get-CompanionRecords).gatekeeper -ne $PID) { throw 'other process cleared' }
    Clear-CompanionProcessRecord 'gatekeeper' $PID 18767
    if (Test-Path -LiteralPath (Join-Path $env:DATA_DIR 'running_pids.json')) { throw 'stale records' }

    # Regression test for update.ps1: short SHA display, no duplicate version line, and diff-only .env.example check
    function Invoke-TestGit {
        $ErrorActionPreference = 'Continue'
        $out = & git.exe @args 2>&1
        if ($LASTEXITCODE -ne 0) { throw "git $($args -join ' ') failed: $($out -join ' ')" }
        return $out
    }
    $env:PAPER_DIR = $null
    $env:PAPER_SERVER_DIR = $null
    $env:DATA_DIR = $null
    $env:COMPANION_ENV_FILE = $null
    $updateSuite = Join-Path $PWD 'update-regression'
    # A local bundle exercises real fetch/pull without spawning Git Bash for file transport.
    $remoteBundle = Join-Path $updateSuite 'main.bundle'
    $seedRepo = Join-Path $updateSuite 'seed'
    $localRepo = Join-Path $updateSuite '本地 repo'
    New-Item -ItemType Directory -Path $seedRepo | Out-Null
    $null = Invoke-TestGit -C $seedRepo init -b main
    foreach ($ps in @('start_all.ps1', 'stop_everything.ps1', 'update.ps1')) {
        Copy-Item -LiteralPath (Join-Path $PWD $ps) -Destination (Join-Path $seedRepo $ps)
    }
    New-Item -ItemType Directory -Path (Join-Path $seedRepo 'assets\cpm') | Out-Null
    [IO.File]::WriteAllText((Join-Path $seedRepo 'assets\cpm\gemini_cat_model.b64'), 'cat-v1')
    [IO.File]::WriteAllText((Join-Path $seedRepo 'assets\cpm\gemini_cat_starry_dress.b64'), 'starry-v1')
    [IO.File]::WriteAllText((Join-Path $seedRepo 'assets\cpm\gemini_cat_winter_cloak.b64'), 'winter-v1')
    $nl = [Environment]::NewLine
    [IO.File]::WriteAllText((Join-Path $seedRepo '.env.example'), 'OLD_OPT=true', [Text.Encoding]::UTF8)
    [IO.File]::WriteAllText((Join-Path $seedRepo 'README.md'), "v1$nl")
    $null = Invoke-TestGit -C $seedRepo add -A
    $null = Invoke-TestGit -C $seedRepo -c user.name=Test -c user.email=test@example.com commit -m 'c1'
    $null = Invoke-TestGit -C $seedRepo bundle create $remoteBundle main
    $c1 = (Invoke-TestGit -C $seedRepo rev-parse HEAD | Select-Object -Last 1).ToString().Trim()

    $null = Invoke-TestGit clone -q -b main $remoteBundle $localRepo
    $mockPaper = Join-Path $localRepo 'paper_server_1.21.11'
    New-Item -ItemType Directory -Path (Join-Path $mockPaper 'plugins') | Out-Null
    [IO.File]::WriteAllText((Join-Path $mockPaper 'server.properties'), "server-port=25565$nl")
    [IO.File]::WriteAllText((Join-Path $mockPaper 'plugins\GeminiVillageWand.jar'), 'jar')
    [IO.File]::WriteAllText((Join-Path $localRepo '.env'), "MC_PORT=25565$nl")

    $outDry = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $localRepo 'update.ps1') -SkipStop -DryRun | Out-String)
    if ($LASTEXITCODE -ne 0) { throw "update.ps1 -DryRun failed: $outDry" }
    if ($outDry -notmatch [regex]::Escape("当前版本 $($c1.Substring(0,7))") -or $outDry -match [regex]::Escape($c1)) {
        throw "unexpected -DryRun version output: $outDry"
    }
    if ($outDry -match 'OLD_OPT|缺少') { throw "unexpected stale env warning in -DryRun: $outDry" }

    # c2 touches README only (no .env.example change): should NOT warn about pre-existing OLD_OPT
    [IO.File]::WriteAllText((Join-Path $seedRepo 'README.md'), "v2$nl")
    $null = Invoke-TestGit -C $seedRepo add README.md
    $null = Invoke-TestGit -C $seedRepo -c user.name=Test -c user.email=test@example.com commit -m 'c2'
    $null = Invoke-TestGit -C $seedRepo bundle create $remoteBundle main
    $c2 = (Invoke-TestGit -C $seedRepo rev-parse HEAD | Select-Object -Last 1).ToString().Trim()

    $out1 = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $localRepo 'update.ps1') -SkipStop | Out-String)
    if ($LASTEXITCODE -ne 0) { throw "update.ps1 c1->c2 failed: $out1" }
    foreach ($name in @('winter_cloak.b64', 'gemini_cat_winter_cloak.b64')) {
        $skin = Join-Path $mockPaper "plugins\GeminiVillageWand\cpm_skins\$name"
        if ([IO.File]::ReadAllText($skin) -cne 'winter-v1') { throw "CPM sync failed: $name" }
    }
    $expectedRange1 = "$($c1.Substring(0,7)) -> $($c2.Substring(0,7))"
    if ($out1 -notmatch [regex]::Escape("版本 $expectedRange1")) { throw "missing short version range in: $out1" }
    if ($out1 -match [regex]::Escape($c1) -or $out1 -match [regex]::Escape($c2)) { throw "unexpected 40-char SHA in: $out1" }
    if (([regex]::Matches($out1, [regex]::Escape($expectedRange1))).Count -ne 1) { throw "duplicate version range in: $out1" }
    if ($out1 -match 'OLD_OPT|缺少') { throw "unexpected stale env warning in: $out1" }

    # c3 adds NEW_OPT to .env.example: should report only NEW_OPT (not OLD_OPT)
    [IO.File]::WriteAllText((Join-Path $seedRepo '.env.example'), "MC_PORT=25565$nl" + "OLD_OPT=true$nl" + "  # OFF=1$nl" + "export NEW_OPT=123$nl" + "NEW_OPT=456")
    $null = Invoke-TestGit -C $seedRepo add .env.example
    $null = Invoke-TestGit -C $seedRepo -c user.name=Test -c user.email=test@example.com commit -m 'c3'
    $null = Invoke-TestGit -C $seedRepo bundle create $remoteBundle main

    $out2 = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $localRepo 'update.ps1') -SkipStop | Out-String)
    if ($LASTEXITCODE -ne 0) { throw "update.ps1 c2->c3 failed: $out2" }
    if ($out2 -notmatch '：NEW_OPT\s' -or $out2 -match 'OLD_OPT|MC_PORT|\bOFF\b') { throw "expected only NEW_OPT in: $out2" }

    # No-op run when already up to date
    $out3 = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $localRepo 'update.ps1') -SkipStop | Out-String)
    if ($LASTEXITCODE -ne 0) { throw "update.ps1 noop failed: $out3" }
    if ($out3 -notmatch '已是最新' -or $out3 -match 'NEW_OPT|OLD_OPT') { throw "unexpected noop output: $out3" }

    # Retry after a completed pull. Local template edits must not count as upstream additions.
    $pending = Join-Path $localRepo '.git\companion-update-pending'
    [IO.File]::WriteAllText($pending, $c2)
    [IO.File]::AppendAllText((Join-Path $localRepo '.env.example'), "$nl" + 'LOCAL_ONLY=1')
    $env:COMPANION_ENV_FILE = 'custom.env'
    [IO.File]::WriteAllText((Join-Path $localRepo 'custom.env'), 'NEW_OPT=', [Text.Encoding]::UTF8)
    $retry = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $localRepo 'update.ps1') -SkipStop | Out-String)
    if ($LASTEXITCODE -ne 0 -or $retry -notmatch '：MC_PORT\s' -or $retry -match 'LOCAL_ONLY|NEW_OPT|OLD_OPT') { throw "retry comparison: $retry" }

    # Exercise empty blobs and a failed show without changing the actual repository.
    [IO.File]::WriteAllText((Join-Path $seedRepo '.env.example'), '')
    $null = Invoke-TestGit -C $seedRepo -c user.name=Test -c user.email=test@example.com commit -am 'empty template'
    Push-Location -LiteralPath $seedRepo
    try {
        $src = [IO.File]::ReadAllText((Join-Path $seedRepo 'update.ps1'))
        . ([scriptblock]::Create($src.Substring($src.IndexOf('function Invoke-UpdateGit'), $src.IndexOf('function Test-ServicesRunning') - $src.IndexOf('function Invoke-UpdateGit'))))
        if (@(Get-AddedExampleSettings HEAD $c2) -cne 'OLD_OPT' -or @(Get-AddedExampleSettings $c2 HEAD).Count) { throw 'empty template' }
    } finally { Pop-Location }
    [IO.File]::WriteAllText($pending, $c2)
    # The mock is process-local. Enter the deployment stage directly, after
    # the real fetch/handoff and retry have already been exercised above.
    $previousHead = (Invoke-TestGit -C $localRepo rev-parse HEAD | Select-Object -Last 1).ToString().Trim()
    $failedShow = & {
        function git.exe {
            if ($args -contains 'show') { throw 'simulated show failure' }
            & (Get-Command git.exe -CommandType Application).Source @args
        }
        & (Join-Path $localRepo 'update.ps1') -SkipStop -DeployFrom $c2 -PreviousHead $previousHead 3>&1 6>&1
    } | Out-String
    if ($failedShow -notmatch '无法比较配置项' -or $failedShow -notmatch '更新完成' -or $failedShow -match 'NEW_OPT|OLD_OPT|MC_PORT' -or (Test-Path -LiteralPath $pending)) { throw "failed show: $failedShow" }
  `;
  const result = runCheck('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    cwd: root,
    env: { ...process.env, PAPER_DIR: '', PAPER_SERVER_DIR: '', BOT_CONTROL_PORT: '18768', GATEKEEPER_PORT: '18767' },
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return { aud06: { saveSeconds: [5,30,120], disconnect: true, pendingExit: true }, syntax: 5, layouts: 2, rejectsReusedPid: true, checksPortAndEntry: true, pidCleanup: true, updateScriptEnvCheck: true };
}


async function checkIssues77_72_73_75() {
  const { isPlannerRequestStale, getPlannerRequestSeq } = await import('../src/plannerBridge.js');
  const { createRestCycleManager } = await import('../src/restScheduler.js');
  const { isDuplicateTranscript, isLikelyEchoTranscript } = await import('../src/voiceChatClient.js');
  const { parseMillFoodServerMessage } = await import('../src/millenaireFoods.js');
  const { resolveGearQuery, parseMillGearServerMessage } = await import('../src/millenaireGear.js');
  const { resolveStartFallFlyingActionId, isEntityGliding } = await import('../src/elytraFlight.js');
  const { BaseStateManager } = await import('../src/baseState.js');
  const { StructuredMemoryManager } = await import('../src/structuredMemory.js');
  const { createPanelServer, sanitizeSsePayload } = await import('../../panel/server.js');

  // --- Issue #72: Planner epoch, Voice echo/dup, Rest phases & Guard mutual exclusion ---
  assert.equal(isPlannerRequestStale({ requestEpoch: 1, getCurrentEpoch: () => 2 }), true);
  assert.equal(isPlannerRequestStale({ requestEpoch: 2, getCurrentEpoch: () => 2 }), false);
  assert.equal(typeof getPlannerRequestSeq(), 'number');
  assert.equal(isDuplicateTranscript('钓鱼！', [{ text: '钓鱼？', ts: 1000 }], 2000, 5000), false);
  assert.equal(isDuplicateTranscript('钓鱼！', [{ text: '钓鱼。', ts: 1000 }], 2000, 5000), true);
  assert.equal(isDuplicateTranscript('帮我建房子', [{ text: '帮我建房子', ts: 1000 }], 2000, 5000), true);
  assert.equal(isLikelyEchoTranscript('好的主人我马上就来', [{ text: '好的主人，我马上就来！', ts: 1000 }], 2000, 6000), true);

  const rest = createRestCycleManager({ workDurationMs: 60000, restDurationMs: 60000 });
  rest.markSessionOnline(1000);
  assert.equal(rest.getPhase(), 'online');
  assert.equal(rest.canAcceptCommands(), true);
  assert.equal(rest.shouldTriggerRest({ isGuardMode: true, allowInterruptGuard: false, now: 61000 }), false);
  assert.equal(rest.shouldTriggerRest({ isGuardMode: true, allowInterruptGuard: true, now: 61000 }), true);
  assert.equal(rest.beginRestTransition(), true);
  rest.enterRest(61000);
  assert.equal(rest.getPhase(), 'resting');
  assert.equal(rest.canAcceptCommands(), false);
  assert.equal(rest.beginReconnect(120999).reason, 'rest_not_elapsed');
  assert.equal(rest.beginReconnect(121000).ok, true);
  assert.equal(rest.beginReconnect(121000).reason, 'already_reconnecting');

  // --- Issue #73: Food parse, Gear resolution, Elytra 1.21.11, Shared chest toggle, Landmarks ---
  assert.equal(parseMillFoodServerMessage('§6[千年美食] §a已发放 §e苹果酒 §7x1 §a给 Alice。').ok, true);
  assert.equal(parseMillFoodServerMessage('§c找不到在线玩家: Alice').ok, false);
  assert.equal(claimActiveFoodOffer('Bob'), false);

  const gExact = resolveGearQuery('诺曼阔剑');
  assert.equal(gExact.status, 'matched');
  const gUnknown = resolveGearQuery('外星激光炮_不存在');
  assert.equal(gUnknown.status, 'not_found');
  assert.equal(parseMillGearServerMessage('[MillGear] OK: 诺曼阔剑 x1 -> Alice (已放入背包)').ok, true);
  assert.equal(parseMillGearServerMessage('[MillGear] FAILED: target_offline | 目标玩家不在线').ok, false);
  assert.equal(parseMillGearServerMessage('[MillGear] OK: 诺曼阔剑 x1 -> Bob', { recipient: 'Alice' }), null);

  assert.equal(resolveStartFallFlyingActionId({ protocolVersion: 774 }), 6);
  assert.equal(resolveStartFallFlyingActionId({ protocolVersion: 770 }), 8);
  assert.equal(isEntityGliding({ entity: { elytraFlying: true } }), true);
  assert.equal(isEntityGliding({ entity: { metadata: { 0: 0x80 } } }), true);
  assert.equal(isEntityGliding({ entity: { elytraFlying: false, metadata: { 0: 0 } } }), false);

  const tmpBase = path.join(tempRoot, 'issue73_base.json');
  const bs = new BaseStateManager(tmpBase);
  bs.setSharedChestsEnabled(false);
  assert.equal(bs.isSharedChestsEnabled(), false);
  assert.equal(bs.pickStaleSharedChest(), null);

  const tmpMem = path.join(tempRoot, 'issue73_mem.json');
  const sm = new StructuredMemoryManager(tmpMem);
  sm.addLandmark({ name: '农舍', x: 10, y: 64, z: 10, dimension: 'overworld', category: 'village_building', buildingId: 'b1' });
  sm.addLandmark({ name: '农舍', x: 80, y: 64, z: 80, dimension: 'overworld', category: 'village_building', buildingId: 'b2' });
  sm.addLandmark({ name: '农舍', x: 10, y: 64, z: 10, dimension: 'the_nether', category: 'village_building', buildingId: 'b3' });
  assert.equal(sm.removeLandmark({ buildingId: 'b1', dimension: 'overworld', confirmed: false }).removedCount, 0);
  assert.equal(sm.removeLandmark({ buildingId: 'b1', dimension: 'overworld', confirmed: true }).removedCount, 1);
  assert.equal(sm.getLandmarks().length, 2);

  // --- Issue #73 (AUD-26/27) & #75 (AUD-29 SSE sanitization) ---
  const sanitized = sanitizeSsePayload({ apiKey: 'sk-secret', BOT_TOKEN: 'tok', safe: 'ok', hasKey: true });
  assert.equal('apiKey' in sanitized, false);
  assert.equal('BOT_TOKEN' in sanitized, false);
  assert.equal(sanitized.safe, 'ok');
  assert.equal(sanitized.hasKey, true);
  assert.equal(typeof createPanelServer, 'function');

  // --- Issue #77, #75 & Emote/CPM static contract verification ---
  const javaSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'paper_plugin_wand/src/main/java/com/geminicat/wand/GeminiVillageWandPlugin.java'), 'utf8');
  assert.ok(javaSrc.includes('SHOP_PROFILES'), 'Missing multi-culture SHOP_PROFILES');
  assert.ok(javaSrc.includes('unsupported_shop_building'), 'Missing unsupported shop feedback');
  assert.ok(javaSrc.includes('CPM_GESTURE_IDS'), 'Missing CPM_GESTURE_IDS map for server-side gesture broadcast');
  assert.ok(javaSrc.includes('ReceiveEventS2C'), 'Missing CPM ReceiveEventS2C server-side gesture broadcast');
  assert.ok(javaSrc.includes('sendPacketToTracking'), 'Missing CPM sendPacketToTracking broadcast');
  assert.ok(javaSrc.includes('cpm$getEncodedModelData'), 'Missing ServerNetH PlayerData.gestureData sync');
  assert.ok(javaSrc.includes('broadcastCpmGesture(target, emoteId, true)'), 'Missing CPM gesture start broadcast');
  assert.ok(javaSrc.includes('broadcastCpmGesture(target, emoteId, false)'), 'Missing CPM gesture stop broadcast');
  assert.ok(javaSrc.includes('broadcastCpmGesture(target, "offer_food", false)'), 'Missing offer_food stop broadcast');

  return { issue77: true, issue72: true, issue73: true, issue75: true, emotesFixed: true };
}

// 真实面板（独立环境）、Bot 控制桥与 UDP 回环。替换游戏连接和云端听写，保留真实 Opus。
async function moriVoiceProbe() {
  const { default: assert } = await import('node:assert/strict');
  const { default: fs } = await import('node:fs');
  const { default: http } = await import('node:http');
  const { default: crypto } = await import('node:crypto');
  const { createSocket, Socket } = await import('node:dgram');
  const { EventEmitter, once } = await import('node:events');
  const { Worker } = await import('node:worker_threads');
  const { registerHooks } = await import('node:module');
  const { default: mineflayer } = await import('mineflayer');
  const { default: Opus } = await import('opusscript');
  const { Vec3 } = await import('vec3');
  registerHooks({
    load(url, context, next) {
      if (url.endsWith('/src/macros.js') || url.endsWith('/src/mimoSpeech.js')) {
        const stub = url.endsWith('/src/macros.js')
          ? 'export const equipBestArmor = (bot, opts) => opts?.signal ? Promise.resolve() : new Promise(() => {});'
          : 'export const transcribePcm48k = async pcm => { if (pcm) globalThis.asrCalls++; return "resume"; };';
        return { format: 'module', shortCircuit: true, source: 'export * from "' + url + '?real";' + stub };
      }
      return next(url, context);
    },
  });
  const { transcribePcm48k } = await import('./src/mimoSpeech.js');
  globalThis.asrCalls = 0;
  assert.equal(await transcribePcm48k(), 'resume', 'offline ASR stub must be installed before loading voice modules');
  const { synthesizeTtsPcm48k } = await import('./src/ttsProvider.js');
  const host = '127.0.0.1';
  const reservation = http.createServer().listen(0, host);
  await once(reservation, 'listening');
  const botUrl = 'http://' + host + ':' + reservation.address().port;
  process.env.BOT_CONTROL_PORT = String(reservation.address().port);
  process.env.BOT_CONTROL_URL = botUrl;
  const file = process.env.COMPANION_ENV_FILE;
  const legacy = 'TTS_ENABLED=false\nTTS_PROVIDER=disabled\n';
  fs.writeFileSync(file, legacy);
  for (const name of Object.keys(process.env)) {
    if (/^(TTS_|MIMO_|XIAOMI_)/.test(name)) delete process.env[name];
  }
  process.env.MIMO_BASE_URL = botUrl;
  process.env.MIMO_API_KEY = 'offline-fixture';
  const panel = new Worker([
    "import { parentPort } from 'node:worker_threads';",
    "import('../panel/server.js').then(({ server }) => {",
    "  server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));",
    "});",
  ].join('\n'), { eval: true });
  const [port] = await once(panel, 'message');
  const base = 'http://' + host + ':' + port;
  const post = (url, body) => fetch(base + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  // 运行实际表单逻辑，验证初始化不偷开，用户主动选择会联动两个方向。
  const html = await (await fetch(base)).text();
  assert.equal(html.match(/onclick="previewTts\(\)"/g)?.length, 2);
  const fields = {};
  const document = { getElementById: id => fields[id] ??= { value: '' }, querySelectorAll: () => [] };
  const form = new Function('document', html.slice(html.indexOf('function setTtsEnabled('),
    html.indexOf('let previewAudio')) + '\nreturn { syncTtsProviderFields, readTtsSettings };')(document);
  assert.match(html, /id="tts-provider" onchange="syncTtsProviderFields\(true\)"/);
  const provider = document.getElementById('tts-provider');
  provider.value = 'disabled';
  form.syncTtsProviderFields();
  assert.equal(form.readTtsSettings().enabled, false);
  for (const value of ['http_custom', 'disabled', 'mori_animalese']) {
    provider.value = value;
    form.syncTtsProviderFields(true);
    assert.equal(fields['tts-enabled'].checked, value !== 'disabled');
  }
  fields['tts-mori-preset'].value = 'lazy';
  fields['tts-mori-speed'].value = '135';
  fields['tts-mori-pitch'].value = '105';
  fields['tts-mori-volume'].value = '82';
  const ttsConfig = form.readTtsSettings();
  const rms = pcm => Math.sqrt(pcm.reduce((n, x) => n + x * x, 0) / pcm.length);
  const metrics = { port, wav: [], opus: [] };
  for (const text of ['你好猫猫', 'Hello Mori']) {
    const response = await post('/api/tts/preview', { ttsConfig, text });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'audio/wav');
    const wav = Buffer.from(await response.arrayBuffer());
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    assert.equal(wav.readUInt16LE(20), 1);
    assert.equal(wav.readUInt16LE(22), 1);
    assert.equal(wav.readUInt32LE(24), 48000);
    assert.equal(wav.readUInt16LE(34), 16);
    const { pcm } = await synthesizeTtsPcm48k(text, { configOverride: ttsConfig });
    assert.ok(pcm instanceof Int16Array && rms(pcm) > 100);
    assert.equal(wav.readUInt32LE(40), pcm.byteLength);
    assert.deepEqual(wav.subarray(44), Buffer.from(pcm.buffer));
    metrics.wav.push({ samples: pcm.length, rms: Math.round(rms(pcm)) });
  }
  assert.equal((await post('/api/tts/preview', { ...ttsConfig, enabled: false })).status, 200);
  assert.equal((await post('/api/tts/preview', { ...ttsConfig, moriVolume: 0 })).status, 422);
  assert.equal(fs.readFileSync(file, 'utf8'), legacy);

  const udp = createSocket('udp4');
  udp.bind(0, host);
  await once(udp, 'listening');
  const key = crypto.randomBytes(16);
  const uuid = crypto.randomBytes(16);
  const alice = crypto.randomBytes(16);
  const client = new EventEmitter();
  const bot = Object.assign(new EventEmitter(), {
    username: 'GeminiCat', _client: client, game: { dimension: 'overworld' },
    entity: { position: new Vec3(0, 64, 0) },
    players: { Alice: { username: 'Alice', uuid: alice.toString('hex'), entity: { position: new Vec3(2, 64, 0) } } },
    inventory: { items: () => [], emptySlotCount: () => 36 }, loadPlugin() {}, chat() {},
    autoEat: { setOpts() {}, enableAuto() {} },
  });
  mineflayer.createBot = () => bot;
  client.write = (name, packet) => {
    if (packet.channel !== 'voicechat:request_secret') return;
    assert.equal(packet.data.readInt32BE(), 20);
    const info = Buffer.alloc(56);
    key.copy(info);
    info.writeInt32BE(udp.address().port, 16);
    uuid.copy(info, 20);
    info.writeInt32BE(1024, 37);
    info.writeDoubleBE(48, 41);
    info.writeInt32BE(1000, 49);
    client.emit('custom_payload', { channel: 'voicechat:secret', data: info });
  };
  const codec = new Opus(48000, 1, Opus.Application.VOIP);
  let remotePort, sequence = 0n;
  let decoded = [];
  const utterances = new EventEmitter();
  const size = n => Buffer.from(n < 128 ? [n] : [128 | (n & 127), n >> 7]);
  function send(plain) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-128-gcm', key, iv);
    const enc = Buffer.concat([iv, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    udp.send(Buffer.concat([Buffer.from([255]), size(enc.length), enc]), remotePort, host);
  }
  udp.on('message', (msg, remote) => {
    remotePort = remote.port;
    assert.equal(msg[0], 255);
    assert.ok(msg.subarray(1, 17).equals(uuid));
    const enc = msg.subarray(msg[17] < 128 ? 18 : 19);
    assert.ok(msg.subarray(17, msg.length - enc.length).equals(size(enc.length)));
    const decipher = crypto.createDecipheriv('aes-128-gcm', key, enc.subarray(0, 12));
    decipher.setAuthTag(enc.subarray(-16));
    const plain = Buffer.concat([decipher.update(enc.subarray(12, -16)), decipher.final()]);
    if (plain[0] === 5) {
      assert.ok(plain.subarray(1).equals(Buffer.concat([uuid, key])));
      return send(Buffer.from([6]));
    }
    if (plain[0] === 9) return send(Buffer.from([10]));
    if (plain[0] === 8) return;
    assert.equal(plain[0], 1);
    const opus = plain.subarray(plain[1] < 128 ? 2 : 3, -9);
    assert.ok(plain.subarray(1, plain.length - 9 - opus.length).equals(size(opus.length)));
    assert.equal(plain.readBigInt64BE(plain.length - 9), sequence++);
    assert.equal(plain.at(-1), 0);
    if (opus.length) {
      if (!decoded.length) utterances.emit('start');
      const frame = codec.decode(opus);
      assert.equal(frame.length, 960 * 2);
      decoded.push(frame);
    } else {
      const pcm = Buffer.concat(decoded);
      const level = rms(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2));
      assert.ok(level > 100, 'silent Opus output');
      metrics.opus.push({ frames: decoded.length, rms: Math.round(level) });
      decoded = [];
      utterances.emit('end');
    }
  });

  await new Promise(resolve => reservation.close(resolve));
  await import('./src/index.js');
  await new Promise(resolve => setImmediate(resolve));
  bot.emit('spawn');
  const state = async () => (await fetch(botUrl + '/state')).json();
  const initial = await state();
  assert.equal(initial.tts.enabled, false);
  assert.equal(initial.tts.provider, 'disabled');
  const test = body => post('/api/control', { action: 'voice_test', ...body }).then(res => res.json());
  const disconnected = await test({ ttsConfig });
  assert.equal(disconnected.ok, false);
  assert.equal(disconnected.reason, 'not_connected');
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  for (let i = 0; i < 80 && !(await state()).voice.connected; i++) await wait(25);
  assert.equal((await state()).voice.connected, true);
  const end = () => once(utterances, 'end', { signal: AbortSignal.timeout(3500) });
  const first = end();
  const draft = await test({ provider: 'mori_animalese', text: 'Hello Mori' });
  assert.equal(draft.ok, true, draft.error);
  await first;
  assert.equal(metrics.opus[0].frames, Math.ceil(draft.pcmSamples / 960));
  assert.equal((await state()).tts.enabled, false);
  assert.equal(fs.readFileSync(file, 'utf8'), legacy);
  const save = async body => {
    const result = await (await post('/api/settings', body)).json();
    assert.ok(result.ok && result.hotReloaded, result.reason);
    return state();
  };
  const live = await save({ ttsConfig, features: { ttsOutput: true } });
  assert.match(fs.readFileSync(file, 'utf8'), /^TTS_ENABLED=true$/m);
  assert.match(fs.readFileSync(file, 'utf8'), /^TTS_PROVIDER=mori_animalese$/m);
  assert.equal(live.featureFlags.ttsOutput, true);
  for (const field of ['provider', 'enabled', 'moriSpeed', 'moriPitch', 'moriPreset', 'moriVolume']) {
    assert.equal(live.voice.tts[field], ttsConfig[field]);
  }

  // 同一段回录在播报中、尾音内和保护结束后分别发送。只有最后一次可调用 ASR。
  const { pcm } = await synthesizeTtsPcm48k('好哒，先原地停下~', { configOverride: ttsConfig });
  assert.ok(pcm.length >= 20 * 960);
  const recording = [];
  for (let i = 0; i <= 20; i++) {
    const opus = i < 20 ? codec.encode(Buffer.from(pcm.buffer, i * 1920, 1920), 960) : Buffer.alloc(0);
    const tail = Buffer.alloc(13);
    tail.writeBigInt64BE(BigInt(i));
    tail.writeFloatBE(48, 8);
    recording.push(Buffer.concat([Buffer.from([2]), alice, alice, size(opus.length), opus, tail]));
  }
  const chat = end();
  const started = once(utterances, 'start', { signal: AbortSignal.timeout(3500) });
  bot.emit('chat', 'Alice', 'stop');
  await started;
  recording.forEach(send);
  await chat;
  await wait(80);
  recording.forEach(send);
  await wait(1450);
  assert.equal(globalThis.asrCalls, 0, 'Mori playback or tail leaked to ASR');
  const voice = end();
  recording.forEach(send);
  await voice;
  assert.equal(globalThis.asrCalls, 1);
  metrics.echoTailVerified = true;
  assert.equal((await state()).voice.lastTranscript, 'resume');
  assert.equal(metrics.opus.length, 3);
  const disabled = await save({ ttsConfig: { provider: 'disabled', enabled: true } });
  assert.equal(disabled.tts.enabled, false);
  const restored = await save({ features: { ttsOutput: true } });
  assert.equal(restored.voice.tts.ready, true);
  assert.equal(restored.voice.tts.provider, 'mori_animalese');
  assert.equal((await save({ ttsConfig: { ...ttsConfig, enabled: false } })).tts.enabled, false);
  await save({ features: { voiceChat: false } });
  assert.equal((await test({ ttsConfig })).reason, 'disabled');
  await save({ features: { voiceChat: true } });
  bot.players.Alice.entity.position.x = 100;
  assert.equal((await test({ ttsConfig })).reason, 'listeners_out_of_range');
  bot.players.Alice.entity.position.x = 2;
  // 在独立进程内模拟系统异步拒绝麦克风包，不能回报发送成功。
  const originalSend = Socket.prototype.send;
  try {
    Socket.prototype.send = function (message, ...args) {
      if (this !== udp && message.length > 64) return setImmediate(args.at(-1), new Error('fixture'));
      return originalSend.call(this, message, ...args);
    };
    const failed = await test({ ttsConfig });
    assert.equal(failed.ok, false);
    assert.equal(failed.reason, 'udp_send_failed');
    assert.equal((await state()).voice.connected, false);
  } finally {
    Socket.prototype.send = originalSend;
  }
  await panel.terminate();
  udp.close();
  codec.delete();
  console.log('MORI_RESULT ' + JSON.stringify(metrics));
}

function checkMoriVoice() {
  const dir = fs.mkdtempSync(path.join(tempRoot, 'mori-'));
  const probe = runNodeProbe('(' + moriVoiceProbe.toString() + ')().then(() => process.exit(0), err => { console.error(err); process.exit(1); });', {
    COMPANION_ENV_FILE: path.join(dir, 'test.env'), DATA_DIR: dir,
    MC_HOST: '127.0.0.1', OWNER_USERNAME: 'Alice', VOICE_ENABLED: 'true', VOICE_ECHO_TAIL_MS: '1400',
    VOICE_BARGE_IN_ENABLED: 'true',
    VOICE_SPEAK_MAX_DISTANCE: '32', VOICE_HEAR_MAX_DISTANCE: '20', VOICE_MIN_SPEECH_RMS: '480',
  });
  assert.equal(probe.status, 0, probe.stderr || probe.stdout);
  return JSON.parse(probe.stdout.match(/MORI_RESULT (.*)/)[1]);
}

async function checkPanelSmoke() {
  const dir = fs.mkdtempSync(path.join(tempRoot, 'panel-'));
  const host = '127.0.0.1';
  const listen = srv => new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, host, () => resolve(srv.address().port));
  });
  let state = { connected: false, restCycle: { phase: 'resting', remainingRestSec: 512 } };
  const bridge = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url === '/state' ? state : { ok: true }));
  });
  const reservation = http.createServer();
  let child;
  let reader;
  try {
    const botPort = await listen(bridge);
    const panelPort = await listen(reservation);
    await new Promise(resolve => reservation.close(resolve));
    const mock = 'http://' + host + ':' + botPort;
    const base = 'http://' + host + ':' + panelPort;
    child = spawn(process.execPath, ['panel/server.js'], {
      cwd: PROJECT_ROOT, stdio: 'ignore', windowsHide: true,
      env: {
        ...process.env, COMPANION_ENV_FILE: path.join(dir, 'isolated.env'), DATA_DIR: dir,
        PANEL_PORT: String(panelPort), BOT_CONTROL_PORT: String(botPort), BOT_CONTROL_URL: mock,
        MC_HOST: host, MC_PORT: String(botPort), PANEL_SSE_POLL_MS: '400',
      },
    });
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('spawn', resolve);
    });
    const signal = AbortSignal.timeout(10000);
    let home;
    while (!home && !signal.aborted && child.exitCode === null) {
      try { home = await fetch(base + '/', { signal }); }
      catch { await new Promise(resolve => setTimeout(resolve, 80)); }
    }
    assert.equal(home?.status, 200);
    const html = await home.text();
    assert.ok(html.includes("setSkinVariant('winter_cloak')"));
    for (const [route, suffix] of [['cpm_preview.png', '_preview.png'], ['cpm_model.cpmproject', '.cpmproject']]) {
      const response = await fetch(base + '/api/' + route + '?variant=winter_cloak', { signal });
      assert.equal(response.status, 200);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()),
        fs.readFileSync(path.join(PROJECT_ROOT, 'assets', 'cpm', 'gemini_cat_winter_cloak' + suffix)));
    }
    const saved = await fetch(base + '/api/skin_mode', {
      method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ variant: 'winter_cloak' }),
    });
    assert.equal((await saved.json()).cpmSkinVariant, 'winter_cloak');
    assert.match(fs.readFileSync(path.join(dir, 'isolated.env'), 'utf8'), /^CPM_SKIN_VARIANT=winter_cloak$/m);
    const buttons = [...html.matchAll(/data-emote="(\w+)" onclick="quickCmd\('([\w]+)'\)"/g)];
    assert.equal(buttons.length, 18);
    assert.deepEqual(new Set(buttons.map(b => b[1])), new Set(Object.keys(EMOTE_PRESETS)));
    for (const [, id, command] of buttons) assert.equal(command, id === 'offer_food' ? 'gift_food' : 'emote_' + id);
    const script = html.split('<script>')[1].split('</script>')[0];
    new Function(script); // 先编译整段内联脚本，再单独执行倒计时函数
    const label = new Function('return ' + script.match(/function restLabel\([\s\S]*?\n\}/)[0])();
    const dashboard = await fetch(base + '/api/dashboard', { signal });
    assert.equal(dashboard.status, 200);
    const rest = (await dashboard.json()).botState.restCycle;
    assert.equal(label(rest), '猫猫午睡中 · 08:32 后回来');
    assert.equal(label(rest, 1), '猫猫午睡中 · 08:31 后回来');
    assert.equal(label({ phase: 'online' }), '');

    const events = await fetch(base + '/api/events', { signal });
    assert.equal(events.status, 200);
    assert.match(events.headers.get('content-type'), /text\/event-stream/);
    reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    async function nextEvent(type) {
      while (true) {
        while (!buffer.includes('\n\n')) {
          const { done, value } = await reader.read();
          assert.ok(!done, 'SSE closed before ' + type);
          buffer += value;
        }
        const end = buffer.indexOf('\n\n');
        const message = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (message.includes('event: ' + type + '\n')) return JSON.parse(message.split('data: ')[1]);
      }
    }
    assert.deepEqual((await nextEvent('snapshot')).botState.restCycle, rest);
    state.restCycle.remainingRestSec--;
    assert.equal(label((await nextEvent('state')).botState.restCycle), '猫猫午睡中 · 08:31 后回来');
    assert.equal((await nextEvent('task')).restCycle.remainingRestSec, 511);
    const work = { mode: 'mine', name: '挖矿', currentCount: 6, targetStack: 64, oreCount: 4, stoneCount: 2 };
    state = { connected: true, restCycle: { phase: 'online' }, isBusy: true, continuousWork: work };
    const task = await nextEvent('task');
    assert.deepEqual(task.continuousWork, work);
    assert.equal(label(task.restCycle), '');
    state.continuousWork = null;
    state.isBusy = false;
    assert.equal((await nextEvent('task')).continuousWork, null);
    return { panelPort, botPort, html: 200, emotes: buttons.length, dashboard: 200, events: 200,
      countdown: '08:32 -> 08:31', taskProgressAndStop: true };
  } finally {
    await reader?.cancel().catch(() => {});
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exit = new Promise(resolve => child.once('exit', resolve));
      child.kill();
      await exit;
    }
    if (reservation.listening) reservation.close();
    bridge.closeAllConnections();
    await new Promise(resolve => bridge.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function checkPantheonLoneBuilding() {
  const gzPath = path.join(PROJECT_ROOT, 'paper_plugin_wand', 'src', 'main', 'resources', 'norman_pantheon.json.gz');
  const managerPath = path.join(PROJECT_ROOT, 'paper_plugin_wand', 'src', 'main', 'java', 'com', 'geminicat', 'wand', 'PantheonManager.java');
  const pluginYmlPath = path.join(PROJECT_ROOT, 'paper_plugin_wand', 'src', 'main', 'resources', 'plugin.yml');
  const blocksRegistryPath = path.join(PROJECT_ROOT, 'bot', 'blueprints', 'millenaire_blocks_registry.json');
  assert.ok(fs.existsSync(gzPath), 'Missing norman_pantheon.json.gz');
  assert.ok(fs.existsSync(managerPath), 'Missing PantheonManager.java');

  const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8'));
  assert.equal(data.id, 'norman_pantheon');
  assert.equal(data.width, 93);
  assert.equal(data.height, 89);
  assert.equal(data.depth, 128);
  assert.equal(data.groundLevel, -1);
  assert.equal(data.minDistanceFromSpawn, 2000);
  assert.equal(data.radius, 120);
  assert.equal(data.max, 1);
  assert.equal(data.protected, false);
  assert.ok(Array.isArray(data.palette) && data.palette.length >= 50);
  assert.ok(Array.isArray(data.blocks) && data.blocks.length >= 80000);
  assert.ok(Array.isArray(data.attachedBlocks) && data.attachedBlocks.length >= 300);
  assert.equal(data.signs.length, 104);
  assert.ok(data.chest && data.chest.x === 46 && data.chest.y === 1 && data.chest.z === 69);

  // Validate every palette block against 1.21.11 minecraft-data and Millenaire NoteBlock registry
  const mcData121 = minecraftData('1.21.11');
  const millReg = JSON.parse(fs.readFileSync(blocksRegistryPath, 'utf8'));
  const validNoteStates = new Set(millReg.map((e) => `instrument=${e.instrument},note=${e.note},powered=${e.powered || 'true'}`));
  const countsByName = new Map();
  for (const spec of data.palette) {
    assert.ok(spec.startsWith('minecraft:'), `Non-vanilla palette entry: ${spec}`);
    const bracket = spec.indexOf('[');
    const shortName = (bracket >= 0 ? spec.slice(10, bracket) : spec.slice(10));
    assert.ok(mcData121.blocksByName[shortName], `Invalid 1.21.11 block in Pantheon palette: ${spec}`);
    if (shortName === 'note_block') {
      const propStr = bracket >= 0 ? spec.slice(bracket + 1, -1) : '';
      assert.ok(validNoteStates.has(propStr), `Unexpected NoteBlock state in Pantheon: ${spec}`);
    }
  }
  for (const b of [...data.blocks, ...data.attachedBlocks]) {
    const spec = data.palette[b[3]];
    const base = spec.includes('[') ? spec.slice(0, spec.indexOf('[')) : spec;
    countsByName.set(base, (countsByName.get(base) || 0) + 1);
  }
  assert.ok((countsByName.get('minecraft:iron_block') || 0) >= 5000, 'Expected >=5000 iron_block in Pantheon');
  assert.ok((countsByName.get('minecraft:gold_block') || 0) >= 900, 'Expected >=900 gold_block in Pantheon');
  assert.ok((countsByName.get('minecraft:lapis_block') || 0) >= 600, 'Expected >=600 lapis_block in Pantheon');
  assert.ok((countsByName.get('minecraft:emerald_block') || 0) >= 130, 'Expected >=130 emerald_block in Pantheon');
  assert.ok((countsByName.get('minecraft:note_block') || 0) >= 100, 'Expected >=100 custom Millenaire blocks in Pantheon');
  assert.equal(countsByName.get('minecraft:oak_planks') || 0, 0, 'Pantheon must have zero oak_planks fallbacks');

  // Verify HoF Chinese signs & unprotected guarantee in PantheonManager.java + plugin.yml
  assert.ok(data.signs.some((s) => Array.isArray(s.lines) && s.lines.some((l) => String(l).includes('Kinniken'))), 'Missing Kinniken HoF plaque');
  const managerSrc = fs.readFileSync(managerPath, 'utf8');
  assert.ok(managerSrc.includes('isNewChunk()'), 'PantheonManager must only queue new chunks');
  assert.ok(!managerSrc.includes('protectedRegions.put'), 'Pantheon must NEVER register into protectedRegions');
  assert.ok(fs.readFileSync(pluginYmlPath, 'utf8').includes('millpantheon:'), 'plugin.yml must register /millpantheon');

  return {
    dimensions: `${data.width}x${data.height}x${data.depth}`,
    totalBlocks: data.blocks.length + data.attachedBlocks.length,
    paletteSize: data.palette.length,
    signs: data.signs.length,
    ironBlocks: countsByName.get('minecraft:iron_block'),
    goldBlocks: countsByName.get('minecraft:gold_block'),
    lapisBlocks: countsByName.get('minecraft:lapis_block'),
    emeraldBlocks: countsByName.get('minecraft:emerald_block'),
    customNoteBlocks: countsByName.get('minecraft:note_block'),
  };
}

async function checkIssue154FarmlandFollowAndProactive() {
  const { reviewWeight, canReplace } = await import('../src/planReview.js');
  const { selectRelevant121Suggestions } = await import('../src/guide121.js');
  const mcData = minecraftData('1.21.11');

  // 1. follow 权重为 0.8
  assert.equal(reviewWeight('follow', 'player'), 0.8);
  assert.equal(canReplace({ planMode: 'replace', priority: 0.8 }, 0.8), false);
  assert.equal(canReplace({ planMode: 'replace', priority: 0.81 }, 0.8), true);

  // 2. 耕地防跳踩田回归校验（含 y=63.9375 经典取整陷阱）
  const farmBlocks = new Map();
  const key = (x, y, z) => `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
  for (let x = -2; x <= 4; x++) {
    for (let z = -2; z <= 4; z++) {
      const isFarm = x >= 0 && x <= 2 && z >= 0 && z <= 2;
      farmBlocks.set(key(x, 63, z), {
        name: isFarm ? 'farmland' : 'grass_block',
        boundingBox: 'block',
        position: new Vec3(x, 63, z),
      });
    }
  }
  farmBlocks.set(key(3, 64, 1), { name: 'stone', boundingBox: 'block', position: new Vec3(3, 64, 1) });
  const mkBot = (pos, extra = {}) => ({
    entity: { position: pos, onGround: true, isInWater: false, isInLava: false, isCollidedHorizontally: false, yaw: 0, pitch: 0, ...extra },
    registry: mcData,
    blockAt: (p) => farmBlocks.get(key(p.x, p.y, p.z)) || { name: 'air', boundingBox: 'empty', position: p.floored() },
  });

  // 站在耕地顶面 (y=63.9375) 朝向平地草方块（曾经 Math.floor(63.9375)=63 导致狂跳！）
  const botOnFarm = mkBot(new Vec3(1.5, 63.9375, 1.5), { isCollidedHorizontally: true });
  assert.equal(shouldJumpAhead(botOnFarm, -Math.PI / 2), false, 'standing on farmland must never jump');
  // 站在草地朝向前方耕地 -> 绝不起跳
  const botFacingFarm = mkBot(new Vec3(-0.4, 64.0, 1.5));
  assert.equal(shouldJumpAhead(botFacingFarm, -Math.PI / 2), false, 'heading onto farmland must never jump');
  // 站在普通草地面向 1 格石头台阶 -> 正常起跳不受影响
  const botFacingStep = mkBot(new Vec3(2.4, 64.0, 3.5));
  farmBlocks.set(key(3, 64, 3), { name: 'stone', boundingBox: 'block', position: new Vec3(3, 64, 3) });
  assert.equal(shouldJumpAhead(botFacingStep, -Math.PI / 2), true, 'normal 1-block step on grass still jumps');

  // pathfinder 寻路安全配置必须拦截跳上/落到/离开耕地起跳并带耕地步进惩罚
  const mv = buildSafeMovements(botOnFarm, { allowClearFoliage: false });
  assert.ok(mv.exclusionAreasStep.some((fn) => fn({ position: new Vec3(1, 64, 1) }) >= 10), 'farmland step penalty active');

  // bodyLanguage 站在耕地上触发 celebrate 时绝不起跳
  let jumpedOnFarm = false;
  const blBot = Object.assign(new EventEmitter(), {
    ...botOnFarm,
    username: 'GeminiCat',
    health: 20,
    isSleeping: false,
    players: {},
    entities: {},
    setControlState: (ctrl, val) => { if (ctrl === 'jump' && val) jumpedOnFarm = true; },
    look: async () => {},
    lookAt: async () => {},
    chat: () => {},
  });
  const bl = attachBodyLanguage(blBot, { ownerUsername: 'Alice', isBusy: () => false });
  await bl.trigger('celebrate');
  await new Promise((r) => setTimeout(r, 40));
  bl.stop();
  assert.equal(jumpedOnFarm, false, 'bodyLanguage celebrate on farmland must not jump');

  // 3. 新版村民工作方块中文别名 & guide121 1.7.10+ 易合成物品库
  assert.equal(resolveItemName('制箭台'), 'fletching_table');
  assert.equal(resolveItemName('切石机'), 'stonecutter');
  assert.equal(resolveItemName('木炭'), 'charcoal');
  assert.equal(resolveItemName('灯笼'), 'lantern');
  const tips = selectRelevant121Suggestions({
    botInv: { oak_planks: 12, flint: 2, iron_ingot: 2, coal: 2, stick: 4 },
    chestInv: {},
    introducedIds: [],
  });
  assert.ok(tips.length >= 3 && tips.every((t) => t.canCraftNow), 'basic resources should unlock multiple canCraftNow 1.7.10+ tips');

  // 4. smeltMacro 支持烧木炭 (charcoal) 并优先选普通熔炉而非高炉
  const oakLogDef = mcData.itemsByName.oak_log;
  const charcoalDef = mcData.itemsByName.charcoal;
  const furnaceBlock = { name: 'furnace', position: new Vec3(1, 64, 0) };
  const blastBlock = { name: 'blast_furnace', position: new Vec3(0, 64, 1) };
  let openedBlock = null;
  let putInType = null;
  let putFuelType = null;
  let outputTaken = 0;
  const smeltBot = {
    entity: { position: new Vec3(0.5, 64, 0.5) },
    registry: mcData,
    inventory: {
      items: () => [{ name: 'oak_log', type: oakLogDef.id, count: 8 }],
      emptySlotCount: () => 30,
    },
    findBlocks: ({ matching }) => {
      const out = [];
      if (matching.includes(mcData.blocksByName.furnace.id)) out.push(furnaceBlock.position);
      if (matching.includes(mcData.blocksByName.blast_furnace.id)) out.push(blastBlock.position);
      return out;
    },
    blockAt: (p) => {
      if (p.equals(furnaceBlock.position)) return furnaceBlock;
      if (p.equals(blastBlock.position)) return blastBlock;
      return { name: 'stone', boundingBox: 'block', position: p };
    },
    pathfinder: { setGoal: () => {}, setMovements: () => {} },
    lookAt: async () => {},
    openFurnace: async (blk) => {
      openedBlock = blk.name;
      let outCount = 0;
      return {
        inventoryStart: 3,
        inventoryEnd: 39,
        slots: Array(39).fill(null),
        inputItem: () => (outCount >= 4 ? null : { name: 'oak_log', type: oakLogDef.id, count: 4 - outCount }),
        fuelItem: () => ({ name: 'oak_log', type: oakLogDef.id, count: 2 }),
        outputItem: () => (outCount > 0 ? { name: 'charcoal', type: charcoalDef.id, count: outCount } : null),
        putFuel: async (type) => { putFuelType = type; },
        putInput: async (type, _m, q) => { putInType = type; outCount = q; },
        takeOutput: async () => { outputTaken = outCount; },
        close: () => {},
      };
    },
  };
  const smeltRes = await smeltMacro(smeltBot, { item: 'charcoal', count: 4 });
  assert.equal(smeltRes.ok, true, `charcoal smelt failed: ${JSON.stringify(smeltRes)}`);
  assert.equal(openedBlock, 'furnace', 'charcoal must use regular furnace, never blast_furnace');
  assert.equal(putInType, oakLogDef.id);
  assert.equal(putFuelType, oakLogDef.id);
  assert.equal(outputTaken, 4);

  return {
    followWeight: 0.8,
    farmlandJumpBlocked: true,
    bodyLanguageFarmSafe: true,
    craftable121Tips: tips.map((t) => t.id),
    charcoalSmeltOk: true,
  };
}

async function checkIssue156CombatTorchAndCraft() {
  const { THREAT_TIERS, getThreatTier, scoreThreat } = await import('../src/threatScore.js');
  const {
    isHostileThreatEntity,
    isEngageableHostile,
    markNeutralMobProvoked,
    isMillenaireCustomNoteBlock,
    syncStaleSharedChestsMacro,
  } = await import('../src/macros.js');
  const { rankThreats, decideTactics } = await import('../src/tacticalCombat.js');
  const { buildWorldSnapshot } = await import('../src/snapshot.js');
  const { BaseStateManager } = await import('../src/baseState.js');

  // 1. 5 级危险分级与全量敌对/激怒中立生物判定
  assert.equal(getThreatTier('warden').tier, 5);
  assert.equal(getThreatTier('wither').tier, 5);
  assert.equal(getThreatTier('elder_guardian').tier, 5);
  assert.equal(getThreatTier('iron_golem').tier, 4);
  assert.equal(getThreatTier('piglin_brute').tier, 4);
  assert.equal(getThreatTier('creeper', { swelling: true }).tier, 4);
  assert.equal(getThreatTier('witch').tier, 3);
  assert.equal(getThreatTier('zombie').tier, 2);
  assert.equal(getThreatTier('silverfish').tier, 1);
  assert.ok(Object.keys(THREAT_TIERS).length >= 50, 'must classify all 1.21.11 hostile & provokable neutral mobs');
  assert.ok(scoreThreat({ hp: 20, nearby: [{ type: 'iron_golem', dist: 4 }] }).score >= 2.9, 'hostile iron_golem must trigger Tier 4 bonus');
  assert.ok(scoreThreat({ hp: 20, nearby: [{ type: 'warden', dist: 8 }] }).score >= 3.6, 'warden must trigger Tier 5 bonus');

  // 和平铁傀儡 & 驯服宠物狼绝不视为敌对；激怒铁傀儡/野生狼/蜜蜂/北极熊可正确识别
  const calmGolem = { name: 'iron_golem', position: new Vec3(4, 64, 0), metadata: { 15: 0, 16: 0 } };
  assert.equal(isHostileThreatEntity(calmGolem), false, 'calm iron_golem must not be hostile');
  assert.equal(isEngageableHostile(calmGolem), false);
  const angryGolem = { name: 'iron_golem', position: new Vec3(4, 64, 0), metadata: { 15: 4, 16: 0 }, height: 2.7 };
  assert.equal(isHostileThreatEntity(angryGolem), true, 'aggressive iron_golem must be hostile');
  assert.equal(isEngageableHostile(angryGolem), true);
  const provokedGolem = { name: 'iron_golem', position: new Vec3(5, 64, 0), metadata: { 15: 0, 16: 0 }, height: 2.7 };
  assert.equal(markNeutralMobProvoked(provokedGolem, 10000), true);
  assert.equal(isHostileThreatEntity(provokedGolem), true, 'provoked iron_golem must be hostile');

  const tamedWolf = { name: 'wolf', position: new Vec3(3, 64, 0), metadata: { 15: 4, 17: 4, 18: 'owner-uuid', 21: 400 } };
  assert.equal(markNeutralMobProvoked(tamedWolf, 10000), false, 'tamed pet wolf must never be marked provoked');
  assert.equal(isHostileThreatEntity(tamedWolf), false, 'tamed pet wolf must never be hostile');
  const angryWildWolf = { name: 'wolf', position: new Vec3(3, 64, 0), metadata: { 15: 0, 17: 0, 21: 200 } };
  assert.equal(isHostileThreatEntity(angryWildWolf), true, 'angry wild wolf must be hostile');
  assert.equal(isEngageableHostile(angryWildWolf), true);
  const angryBee = { name: 'bee', position: new Vec3(3, 65, 0), metadata: { 15: 0, 18: 300 } };
  assert.equal(isHostileThreatEntity(angryBee), true);
  const standingBear = { name: 'polar_bear', position: new Vec3(4, 64, 0), metadata: { 15: 0, 17: true } };
  assert.equal(isHostileThreatEntity(standingBear), true);

  // 2. 敌对铁傀儡重装应对 + 女巫地面优先剑砍冲脸而非弓箭对射
  const mkBot = (entities) => ({
    entity: { position: new Vec3(0, 64, 0), eyeHeight: 1.62 },
    entities: Object.fromEntries(entities.map((e, i) => [i + 1, { id: i + 1, ...e }])),
    world: { raycast: () => null },
    game: { dimension: 'minecraft:overworld' },
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
  });
  const witchMob = { name: 'witch', position: new Vec3(11, 64, 0), metadata: {}, height: 1.95 };
  const witchThreats = rankThreats(mkBot([witchMob]), isEngageableHostile, 20);
  assert.equal(witchThreats.length, 1);
  assert.equal(witchThreats[0].tier, 3);
  assert.equal(
    decideTactics(witchThreats, { health: 20, canBuild: true, canShoot: true, elevated: false }).action,
    'melee',
    'ground witch must be rushed with sword instead of bow duel'
  );
  assert.equal(
    decideTactics(witchThreats, { health: 20, canBuild: true, canShoot: true, elevated: false, pillarHeight: 2 }).action,
    'melee',
    'low-ceiling cave witch must also prefer melee rush'
  );
  assert.equal(
    decideTactics(witchThreats, { health: 20, canBuild: true, canShoot: true, elevated: true }).action,
    'bow',
    'elevated perch may still bow witch without jumping off'
  );

  const golemThreats = rankThreats(mkBot([angryGolem]), isEngageableHostile, 20);
  assert.equal(golemThreats.length, 1);
  assert.equal(golemThreats[0].brute, true, 'hostile iron_golem must be treated as brute');
  assert.equal(golemThreats[0].tier, 4);
  assert.equal(
    decideTactics(golemThreats, { health: 20, canBuild: true, canShoot: true, elevated: false }).action,
    'pillar',
    'hostile iron_golem at 4 blocks should trigger pillar safety'
  );

  // 3. 千年村庄自定义方块插火把支持（Bot 侧 + Paper 插件源码）
  assert.equal(
    isMillenaireCustomNoteBlock({ name: 'note_block', getProperties: () => ({ powered: 'true', instrument: 'banjo', note: 2 }) }),
    true
  );
  assert.equal(
    isMillenaireCustomNoteBlock({ name: 'note_block', getProperties: () => ({ powered: 'false', instrument: 'harp', note: 0 }) }),
    false
  );
  const pluginSrc = fs.readFileSync(
    path.join(PROJECT_ROOT, 'paper_plugin_wand', 'src', 'main', 'java', 'com', 'geminicat', 'wand', 'GeminiVillageWandPlugin.java'),
    'utf8'
  );
  assert.ok(pluginSrc.includes('event.setUseItemInHand(Event.Result.ALLOW)'), 'plugin must allow item placement on Millenaire custom blocks');
  assert.ok(pluginSrc.includes('event.getBlockAgainst()'), 'onBlockPlace must preserve adjacent Millenaire custom note_blocks');

  // 4. 共享箱子快照原料优先级 + 过期箱子同步宏
  const tmpBasePath = path.join(tempRoot, 'issue156_base_state.json');
  const bs = new BaseStateManager(tmpBasePath);
  const crowdedItems = {};
  for (let i = 0; i < 18; i++) crowdedItems[`junk_block_${i}`] = 500 - i;
  crowdedItems.iron_ingot = 6;
  crowdedItems.leather = 2;
  crowdedItems.flint = 3;
  crowdedItems.copper_ingot = 4;
  bs.upsertSharedChest(new Vec3(2, 64, 0), crowdedItems);
  const snapBot = {
    entity: { position: new Vec3(0, 64, 0) },
    game: { dimension: 'minecraft:overworld' },
    health: 20,
    food: 20,
    time: { isDay: true },
    inventory: { items: () => [], emptySlotCount: () => 36 },
    entities: {},
    players: {},
    registry: { blocksByName: {} },
    findBlocks: () => [],
    findBlock: () => null,
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
  };
  const snap = buildWorldSnapshot(snapBot, { includeEnv: true, baseState: bs, ownerUsername: 'Alice' });
  assert.equal(snap.base.sharedChestItems.iron_ingot, 6, 'iron_ingot must not be truncated out of sharedChestItems');
  assert.equal(snap.base.sharedChestItems.leather, 2, 'leather must not be truncated out of sharedChestItems');
  assert.equal(snap.base.sharedChestItems.flint, 3, 'flint must not be truncated out of sharedChestItems');
  assert.equal(snap.base.sharedChestItems.copper_ingot, 4, 'copper_ingot must not be truncated out of sharedChestItems');

  // 未同步的新箱子经 syncStaleSharedChestsMacro 自动巡检后写入 baseState
  const bs2 = new BaseStateManager(path.join(tempRoot, 'issue156_sync_state.json'));
  const chestPos = new Vec3(1, 64, 0);
  bs2.touchSharedChestDiscovery(chestPos);
  assert.deepEqual(bs2.getAggregatedChestItems(), {});
  const mcData = minecraftData('1.21.11');
  const chestBlock = {
    name: 'chest',
    type: mcData.blocksByName.chest.id,
    position: chestPos,
    boundingBox: 'block',
    getProperties: () => ({ type: 'single', facing: 'north' }),
  };
  const syncBot = {
    entity: { position: new Vec3(0.5, 64, 0.5), eyeHeight: 1.62 },
    game: { dimension: 'minecraft:overworld', worldName: 'world' },
    registry: mcData,
    world: { raycast: () => null },
    inventory: { items: () => [], slots: [] },
    findBlocks: () => [chestPos],
    blockAt: (p) => {
      if (p.equals(chestPos)) return chestBlock;
      if (p.y < 64) return { name: 'stone', boundingBox: 'block', position: p };
      return { name: 'air', boundingBox: 'empty', position: p };
    },
    pathfinder: { setGoal: () => {}, setMovements: () => {} },
    lookAt: async () => {},
    openContainer: async () => ({
      containerItems: () => [{ name: 'iron_ingot', count: 14 }, { name: 'flint', count: 4 }],
      close: () => {},
    }),
  };
  const syncRes = await syncStaleSharedChestsMacro(syncBot, { baseState: bs2, maxChests: 2, radius: 16 });
  assert.equal(syncRes.ok, true);
  assert.equal(syncRes.syncedCount, 1);
  assert.equal(bs2.getAggregatedChestItems().iron_ingot, 14);
  assert.equal(bs2.getAggregatedChestItems().flint, 4);

  return {
    threatTiersCount: Object.keys(THREAT_TIERS).length,
    ironGolemBruteAndPillar: true,
    tamedWolfProtected: true,
    witchGroundMelee: true,
    millCustomBlockTorchAllowed: true,
    sharedChestPriorityAndSync: true,
  };
}

async function checkIssue167FreePlayChannel() {
  // 1. ALLOWED_ACTIONS、8 分钟固定时长、每小时 3 次、无回合硬上限与动态替换权重
  assert.equal(ALLOWED_ACTIONS.has('free_play'), true, 'ALLOWED_ACTIONS must include free_play');
  assert.equal(FREE_PLAY_DEFAULTS.cooldownMinutes, 15, 'default cooldown must be 15 minutes');
  assert.equal(FREE_PLAY_DEFAULTS.maxPerHour, 3, 'default maxPerHour must be 3');
  assert.equal(FREE_PLAY_DEFAULTS.maxTurns, 0, 'default maxTurns must be 0 (unlimited)');
  assert.equal(FREE_PLAY_DEFAULTS.durationMs, 480000, 'default duration must be fixed 8 minutes');
  assert.equal(FREE_PLAY_DEFAULTS.leashRadius, 128, 'default leashRadius must be 128 blocks');
  assert.equal(reviewWeight('follow', 'player'), 0.8, 'owner-triggered follow replacement weight must be 0.8');
  assert.equal(reviewWeight('follow', 'autonomous'), 0.6, 'model-triggered follow replacement weight must be 0.6');
  assert.equal(reviewWeight('guard', 'autonomous'), 0.8, 'guard replacement weight must be 0.8');
  assert.equal(
    canReplace({ planMode: 'replace', action: 'free_play', steps: [{ action: 'free_play', args: {} }] }, 0.6),
    false,
    'new task without model-assigned priority must never replace via a hardcoded weight'
  );
  assert.equal(
    canReplace({ planMode: 'replace', priority: 0.7, action: 'free_play', steps: [{ action: 'free_play', args: {} }] }, 0.6),
    true,
    'model-assigned priority 0.7 must replace autonomous follow (0.6)'
  );
  assert.equal(
    canReplace({ planMode: 'replace', priority: 0.7, action: 'free_play', steps: [{ action: 'free_play', args: {} }] }, 0.8),
    false,
    'model-assigned priority 0.7 must NOT replace owner follow (0.8)'
  );
  assert.equal(
    canReplace({ planMode: 'replace', priority: 0.85, action: 'free_play', steps: [{ action: 'free_play', args: {} }] }, 0.8),
    true,
    'model-assigned priority 0.85 must replace owner follow (0.8)'
  );

  const parsedMain = parsePlannerOutput(JSON.stringify({
    goal: '河边自由散步',
    skipNextPlanning: true,
    steps: [{ action: 'free_play', args: { goal: '去河边种两朵花', durationSec: 999, maxTurns: 99 } }],
    say: '我去逛一会儿喵~',
  }));
  assert.equal(parsedMain.action, 'free_play');
  assert.equal(parsedMain.args.durationSec, 480, 'free_play durationSec must be fixed at 480s (8 min)');
  assert.equal(parsedMain.args.maxTurns, undefined, 'free_play must not inject an artificial maxTurns cap');

  // 面板文案校验
  if (!args['free-play-only']) {
    const panelHtml = fs.readFileSync(path.join(PROJECT_ROOT, 'panel', 'public', 'index.html'), 'utf8');
    assert.ok(panelHtml.includes('猫猫可以自己玩一会'), 'panel toggle must be renamed to 猫猫可以自己玩一会');
    assert.ok(panelHtml.includes('DeepSeek-flash1214'), 'panel description must note DeepSeek-flash1214 500B+ recommendation');
  }

  // 2. 冷却（15m）、每小时次数（4次）与在线/维度/夜间门控
  const t0 = 1_800_000_000_000;
  const tracker = { proactiveTpaHistory: [], freePlayHistory: [], lastFreePlayEndedAt: null };
  assert.equal(
    computeFreePlayQuota(tracker, { ownerOnline: true, dimension: 'overworld', time: 'day' }, t0).allowed,
    true
  );
  assert.equal(
    computeFreePlayQuota(tracker, { ownerOnline: false, dimension: 'overworld', time: 'day' }, t0).blockedReason,
    'owner_offline'
  );
  assert.equal(
    computeFreePlayQuota(tracker, { ownerOnline: true, dimension: 'the_nether', time: 'day' }, t0).blockedReason,
    'unsafe_dimension'
  );
  assert.equal(
    computeFreePlayQuota(tracker, { ownerOnline: true, dimension: 'overworld', time: 'night', nearHome: false, ownerDist: 50 }, t0).blockedReason,
    'night'
  );
  assert.equal(
    computeFreePlayQuota(tracker, { ownerOnline: true, dimension: 'overworld', time: 'night', nearHome: true, ownerDist: 50 }, t0).allowed,
    true
  );

  recordFreePlaySession(tracker, t0);
  const cd1 = computeFreePlayQuota(tracker, { ownerOnline: true }, t0 + 5 * 60000);
  assert.equal(cd1.allowed, false);
  assert.equal(cd1.blockedReason, 'cooldown');
  assert.equal(cd1.cooldownRemainingMin, 10);
  assert.equal(
    computeFreePlayQuota(tracker, { ownerOnline: true }, t0 + 15 * 60000).allowed,
    true
  );

  // 连续 3 次后触发每小时 3 次封顶
  recordFreePlaySession(tracker, t0 + 15 * 60000);
  recordFreePlaySession(tracker, t0 + 30 * 60000);
  const hrCap = computeFreePlayQuota(tracker, { ownerOnline: true }, t0 + 50 * 60000);
  assert.equal(hrCap.allowed, false);
  assert.equal(hrCap.blockedReason, 'hourly_limit');
  assert.equal(hrCap.usedLastHour, 3);
  assert.equal(
    computeFreePlayQuota(tracker, { ownerOnline: true }, t0 + 61 * 60000).allowed,
    true
  );

  // 3. 15x15 ASCII 雷达与主脑提示词集成
  const radarBlocks = new Map([
    ['1,64,0', { name: 'water', boundingBox: 'empty', position: new Vec3(1, 64, 0) }],
    ['-1,64,0', { name: 'oak_log', boundingBox: 'block', position: new Vec3(-1, 64, 0) }],
    ['0,64,-1', { name: 'farmland', boundingBox: 'block', position: new Vec3(0, 64, -1) }],
    ['0,65,1', { name: 'orange_tulip', boundingBox: 'empty', position: new Vec3(0, 65, 1) }],
    ['2,65,0', { name: 'oak_sign', boundingBox: 'empty', position: new Vec3(2, 65, 0) }],
  ]);
  const radarBot = {
    entity: { position: new Vec3(0, 64, 0) },
    blockAt: (p) => {
      const k = `${p.x},${p.y},${p.z}`;
      if (radarBlocks.has(k)) return radarBlocks.get(k);
      if (p.y <= 63) return { name: 'grass_block', boundingBox: 'block', position: p };
      return { name: 'air', boundingBox: 'empty', position: p };
    },
  };
  const radarText = renderAsciiRadar(radarBot, {
    radius: 7,
    ownerEnt: { position: new Vec3(3, 64, -2) },
  });
  const radarLines = radarText.split('\n');
  assert.equal(radarLines.length, 16, '1 header + 15 radar rows');
  assert.equal(radarLines[8][7], '@', 'center cell must be @');
  assert.equal(radarLines[8][8], '~', 'east cell must be water ~');
  assert.equal(radarLines[8][6], 'T', 'west cell must be log T');
  assert.equal(radarLines[7][7], '=', 'north cell must be farmland =');
  assert.equal(radarLines[9][7], '*', 'south cell must show flower *');
  assert.equal(radarLines[8][9], 'S', 'sign cell must show S');
  assert.equal(radarLines[6][10], 'P', 'owner cell must show P');

  const ctxMgr = new SandwichContextManager(path.join(tempRoot, 'issue167_memory.json'));
  ctxMgr.updateSnapshot({
    pos: [0, 64, 0],
    dimension: 'overworld',
    time: 'day',
    ownerOnline: true,
    ownerName: 'Alice',
    ownerDist: 10,
    proactiveState: { freePlayQuota: hrCap },
  });
  const mainPayload = ctxMgr.buildPlannerPayload({ type: 'proactive_idle_tick' });
  assert.ok(mainPayload.systemPrompt.includes('free_play'), 'SYSTEM_PROMPT must document free_play');
  assert.ok(mainPayload.userPrompt.includes('free_play 当前不可自主选用'), 'cooldown hint must appear when blocked');

  // 4. 单回合 JSON 解析（兼容 agy 信封、限流 8 步）
  const agyWrapped = JSON.stringify({
    model: 'gemini-helium-low',
    response: '```json\n{"thought":"去河边看看","actions":[{"op":"go","x":1,"y":64,"z":2},{"op":"put","item":"oak_planks","x":2,"y":63,"z":2},{"op":"write_sign","x":2,"y":64,"z":2,"lines":["橘子湾","猫猫到此一游"]},{"op":"emote","name":"happy"},{"op":"wait","sec":2}],"say":"来河边透透气喵~","done":false}\n```',
  });
  const parsedTurn = parseFreePlayTurnOutput(agyWrapped);
  assert.equal(parsedTurn.actions.length, 5, '5 actions must be kept under new 8-action cap');
  assert.equal(parsedTurn.actions[2].op, 'write_sign');
  assert.deepEqual(parsedTurn.actions[2].lines, ['橘子湾', '猫猫到此一游']);
  const tenActions = parseFreePlayTurnOutput(JSON.stringify({
    thought: 'batch',
    actions: Array.from({ length: 10 }, () => ({ op: 'wait', sec: 1 })),
  }));
  assert.equal(tenActions.actions.length, 8, 'actions must cap at 8 per step');

  // 5. 安全护栏校验（村庄建筑、箱子/床/耕地/危险物品）
  const fakeBuilder = {
    getStatus: () => ({
      buildings: [{ id: 'norman_house', dimension: 'overworld', anchor: { x: 10, y: 63, z: 10 }, width: 8, height: 8, depth: 8 }],
    }),
  };
  assert.equal(isPosInsideProtectedBuilding(new Vec3(14, 65, 14), fakeBuilder, 'overworld'), true);
  assert.equal(isPosInsideProtectedBuilding(new Vec3(50, 65, 50), fakeBuilder, 'overworld'), false);
  assert.equal(isDigBlockedBlock('chest'), true);
  assert.equal(isDigBlockedBlock('white_bed'), true);
  assert.equal(isDigBlockedBlock('farmland'), true);
  assert.equal(isDigBlockedBlock('wheat'), true);
  assert.equal(isDigBlockedBlock('oak_sign'), true);
  assert.equal(isDigBlockedBlock('note_block', { name: 'note_block', getProperties: () => ({ powered: 'true', instrument: 'banjo', note: 2 }) }), true);
  assert.equal(isDigBlockedBlock('orange_tulip'), false);
  assert.equal(isDigBlockedBlock('dirt'), false);
  assert.equal(isPutBlockedItem('lava_bucket'), true);
  assert.equal(isPutBlockedItem('water_bucket'), true);
  assert.equal(isPutBlockedItem('tnt'), true);
  assert.equal(isPutBlockedItem('oak_planks'), false);
  assert.equal(isPutBlockedItem('oak_sign'), false);

  // 6. 多回合 runFreePlaySession 闭环（放置 + 刻字木牌 + 发言限流 + 下马/下船清理 + 记忆/地标回传）
  const mcData = minecraftData('1.21.11');
  const placedMap = new Map();
  const updatedSigns = [];
  const spoken = [];
  const emotes = [];
  let dismounted = false;
  const mockFpBot = {
    entity: { position: new Vec3(0.5, 64, 0.5), isInWater: false, isCollidedHorizontally: false },
    game: { dimension: 'minecraft:overworld' },
    health: 20,
    food: 20,
    oxygenLevel: 20,
    time: { isDay: true, timeOfDay: 4000 },
    isRaining: false,
    heldItem: null,
    vehicle: { name: 'oak_boat' },
    dismount: () => { dismounted = true; mockFpBot.vehicle = null; },
    registry: mcData,
    entities: {},
    players: {},
    inventory: {
      items: () => [
        { name: 'oak_planks', type: mcData.itemsByName.oak_planks.id, count: 8 },
        { name: 'oak_sign', type: mcData.itemsByName.oak_sign.id, count: 2 },
      ],
      emptySlotCount: () => 34,
    },
    blockAt: (p) => {
      const k = `${p.x},${p.y},${p.z}`;
      if (placedMap.has(k)) return placedMap.get(k);
      if (p.y <= 63) return { name: 'grass_block', boundingBox: 'block', position: p.clone() };
      return { name: 'air', boundingBox: 'empty', position: p.clone() };
    },
    findBlocks: () => [new Vec3(2, 63, 0)],
    findBlock: () => null,
    equip: async (it) => { mockFpBot.heldItem = it; },
    lookAt: async () => {},
    placeBlock: async (ref, face) => {
      const dst = ref.position.plus(face);
      const nm = mockFpBot.heldItem?.name || 'oak_planks';
      placedMap.set(`${dst.x},${dst.y},${dst.z}`, {
        name: nm, getSignText: () => ['', ''],
        boundingBox: nm.includes('sign') ? 'empty' : 'block',
        position: dst.clone(),
      });
    },
    updateSign: (blk, text) => {
      blk.getSignText = () => [text, ''];
      updatedSigns.push({ pos: blk.position.toArray(), text });
    },
    clearControlStates: () => {},
    pathfinder: { setGoal: () => {}, setMovements: () => {} },
  };

  let turnCalls = 0;
  let seenTurn2Prompt = '';
  const sessionRes = await runFreePlaySession(mockFpBot, {
    goal: '在草地上立一块纪念木牌',
    durationMs: 60000,
    maxTurns: 4,
    minTurnGapMs: 1000,
    millenaireBuilder: fakeBuilder,
    bodyLanguage: { trigger: (n) => emotes.push(n) },
    say: (t) => { spoken.push(t); return true; },
    requestTurn: async (payload, { parse }) => {
      turnCalls += 1;
      assert.equal(payload.systemPrompt, FREE_PLAY_SYSTEM_PROMPT, 'must reuse static FREE_PLAY_SYSTEM_PROMPT for prefix caching');
      if (turnCalls === 1) {
        return {
          parsed: parse(JSON.stringify({
            thought: '先放块木板再立牌子',
            actions: [
              { op: 'look_blocks', query: 'grass_block', radius: 8, count: 2 },
              { op: 'put', item: 'oak_planks', x: 2, y: 64, z: 0 },
              { op: 'write_sign', x: 2, y: 65, z: 0, lines: ['橘子湾', '猫猫的小木牌'] },
              { op: 'emote', name: 'happy' },
            ],
            say: '我在草地上立了块小木牌喵~',
            done: false,
          })),
        };
      }
      seenTurn2Prompt = payload.userPrompt;
      return {
        parsed: parse(JSON.stringify({
          thought: '木牌刻好啦，收工交回主脑',
          actions: [{ op: 'say', text: '这句在30秒冷却内会被静音防刷屏' }],
          done: true,
          summary: '放了橡木板并立了橘子湾小木牌',
          memory: '在草地立了橘子湾纪念木牌',
          landmark: { name: '猫猫木牌角', category: 'landmark' },
        })),
      };
    },
  });
  assert.equal(sessionRes.ok, true);
  assert.equal(sessionRes.reason, 'done');
  assert.equal(sessionRes.turns, 2);
  assert.equal(dismounted, true, 'must dismount vehicle on exit');
  assert.equal(updatedSigns.length, 1);
  assert.equal(updatedSigns[0].text, '橘子湾\n猫猫的小木牌');
  assert.equal(spoken.length, 1, 'second say inside 30s cooldown must be throttled');
  assert.deepEqual(emotes, ['happy']);
  assert.ok(seenTurn2Prompt.includes('已立牌(2,65,0)'), 'turn 2 prompt must carry turn 1 action feedback');
  assert.equal(sessionRes.memory, '在草地立了橘子湾纪念木牌');
  assert.equal(sessionRes.landmark?.name, '猫猫木牌角');

  // 阻止覆盖玩家已有木牌
  const existingSignRes = await executeFreePlayOp(
    {
      ...mockFpBot,
      blockAt: (p) => (p.equals(new Vec3(3, 64, 0))
        ? { name: 'oak_sign', boundingBox: 'empty', position: p }
        : mockFpBot.blockAt(p)),
    },
    { op: 'write_sign', x: 3, y: 64, z: 0, lines: ['覆盖测试'] },
    { placedSigns: new Map(), leashOrigin: new Vec3(0, 64, 0), leashRadius: 48, isInDanger: () => false }
  );
  assert.equal(existingSignRes.ok, false, 'must refuse overwriting existing player sign');

  // 危险中断：未提供 onDangerDefend 时立刻退出；提供 onDangerDefend 时自动切 defend，脱险后暂停续时并继续完成自由游玩！
  let dangerCalls = 0;
  const dangerRes = await runFreePlaySession(mockFpBot, {
    goal: '遇险无护卫兜底测试',
    isInDanger: () => true,
    requestTurn: async () => { dangerCalls += 1; return null; },
  });
  assert.equal(dangerRes.reason, 'danger');
  assert.equal(dangerCalls, 0);

  // 遇险自动切换 defend -> 危险解除 -> 补回暂停时间 -> 继续完成后续自由游玩脚本！
  let activeDanger = true;
  let defendInvoked = 0;
  let resumeTurns = 0;
  let sawResumeLog = '';
  const defendResumeRes = await runFreePlaySession(mockFpBot, {
    goal: '遇险护卫后继续搭桥',
    durationMs: 30000,
    maxTurns: 4,
    minTurnGapMs: 1000,
    dangerPollMs: 100,
    isInDanger: () => activeDanger,
    onDangerDefend: async () => {
      defendInvoked += 1;
      await new Promise((r) => setTimeout(r, 220));
      activeDanger = false;
      return { ok: true, note: '击退了靠近的僵尸，恢复安全' };
    },
    requestTurn: async (payload, { parse }) => {
      resumeTurns += 1;
      sawResumeLog = payload.userPrompt;
      return {
        parsed: parse(JSON.stringify({
          thought: '危险解除了，用沙箱 JS 循环铺 3 块桥板！',
          code: `for (let x = 1; x <= 3; x++) { await put('oak_planks', x, 64, 1); } log('桥板数量', n('oak_planks'), '中心方块', at(2, 64, 1)?.name);`,
          done: true,
          summary: '击退僵尸后继续铺好了 3 块小木桥',
        })),
      };
    },
  });
  assert.equal(defendResumeRes.ok, true);
  assert.equal(defendResumeRes.reason, 'done');
  assert.equal(defendInvoked, 1, 'must automatically switch to defend on danger');
  assert.equal(defendResumeRes.defenseCount, 1);
  assert.ok(defendResumeRes.defensePausedMs >= 180, 'defense pause time must be credited back to session timer');
  assert.equal(resumeTurns, 1);
  assert.ok(sawResumeLog.includes('击退了靠近的僵尸'), 'post-defend prompt must see defense resume log');
  assert.equal(placedMap.get('1,64,1')?.name, 'oak_planks');
  assert.equal(placedMap.get('2,64,1')?.name, 'oak_planks');
  assert.equal(placedMap.get('3,64,1')?.name, 'oak_planks');

  // 沙箱隔离校验：禁止访问 process/require，且拒绝在脚本中破坏受保护方块，同时拦截死循环
  const escapeRes = await executeFreePlayCode(
    mockFpBot,
    `log(typeof process, typeof require); const r = await dig(1, 64, 1); log('dig', r.ok);`,
    { placedSigns: new Map(), leashOrigin: new Vec3(0, 64, 0), leashRadius: 48, isInDanger: () => false }
  );
  assert.ok(escapeRes.logs[0]?.includes('undefined undefined'), `sandbox leaked globals: ${escapeRes.logs[0]}`);
  const loopRes = await executeFreePlayCode(
    mockFpBot,
    `while (true) {}`,
    { placedSigns: new Map(), leashOrigin: new Vec3(0, 64, 0), leashRadius: 48, isInDanger: () => false },
    { scriptTimeoutMs: 4000 }
  );
  assert.equal(loopRes.ok, false, 'sync infinite loop must be terminated by vm timeout');

  // 7. requestFreePlayTurn 接入 OpenAI 兼容接口并验证 system/user 前缀分离
  const seenApiBodies = [];
  const mockServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      seenApiBodies.push(JSON.parse(raw));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ thought: 'ok', actions: [], done: true, summary: 'api_ok' }) } }],
        usage: { prompt_tokens_details: { cached_tokens: 320 } },
      }));
    });
  });
  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const { port: mockPort } = mockServer.address();
  const prevEnv = {
    PLANNER_BACKEND: process.env.PLANNER_BACKEND,
    CUSTOM_BASE_URL: process.env.CUSTOM_BASE_URL,
    CUSTOM_MODEL: process.env.CUSTOM_MODEL,
    CUSTOM_API_KEY: process.env.CUSTOM_API_KEY,
  };
  try {
    process.env.PLANNER_BACKEND = 'custom';
    process.env.CUSTOM_BASE_URL = `http://127.0.0.1:${mockPort}/v1`;
    process.env.CUSTOM_MODEL = 'test-freeplay-model';
    process.env.CUSTOM_API_KEY = 'test-key';
    const apiRes = await requestFreePlayTurn(
      { systemPrompt: FREE_PLAY_SYSTEM_PROMPT, userPrompt: '# 目标: 测试', deltaPrompt: '只供 agy 续接' },
      { parse: parseFreePlayTurnOutput, timeoutMs: 10000 }
    );
    assert.equal(apiRes.parsed.summary, 'api_ok');
    assert.equal(apiRes.cachedTokens, 320);
    assert.equal(getPlannerTelemetry().cachedTokens, 320);
    assert.equal(seenApiBodies[0].messages[1].content, '# 目标: 测试');
    assert.equal(seenApiBodies.length, 1);
    assert.equal(seenApiBodies[0].messages[0].role, 'system');
    assert.equal(seenApiBodies[0].messages[0].content, FREE_PLAY_SYSTEM_PROMPT);

    process.env.PLANNER_BACKEND = 'fallback';
    await assert.rejects(
      () => requestFreePlayTurn({ systemPrompt: FREE_PLAY_SYSTEM_PROMPT, userPrompt: 'test' }, { parse: parseFreePlayTurnOutput }),
      /fallback/i
    );
  } finally {
    mockServer.close();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  // 8. 室内/洞穴水平切片感知、chip 防岩浆/防挖脚下、writeBook、墙牌自动潜行、按实体ID交互、小纸条持久化与同轮前缀缓存稳定性
  const indoorBlocks = new Map([
    ['1,65,0', { name: 'iron_ore', boundingBox: 'block', position: new Vec3(1, 65, 0) }],
    ['-1,64,0', { name: 'barrel', boundingBox: 'block', position: new Vec3(-1, 64, 0) }],
    ['0,65,-1', { name: 'oak_wall_sign', boundingBox: 'empty', position: new Vec3(0, 65, -1) }],
  ]);
  const indoorBot = {
    entity: { position: new Vec3(0, 64, 0) },
    blockAt: (p) => {
      const k = `${p.x},${p.y},${p.z}`;
      if (indoorBlocks.has(k)) return indoorBlocks.get(k);
      if (p.y >= 66) return { name: 'stone', boundingBox: 'block', position: p };
      if (p.y <= 63) return { name: 'stone', boundingBox: 'block', position: p };
      return { name: 'air', boundingBox: 'empty', position: p };
    },
  };
  assert.equal(hasOverheadCover(indoorBot, new Vec3(0, 64, 0)), true, 'stone ceiling must trigger overhead cover');
  const indoorRadar = renderAsciiRadar(indoorBot, { radius: 4 });
  const indoorLines = indoorRadar.split('\n');
  assert.ok(indoorLines[0].includes('室内/墙面切片'), 'indoor radar header must indicate horizontal slice mode');
  assert.equal(indoorLines[5][5], 'O', 'wall iron_ore at eye level must render as O even under stone roof');
  assert.equal(indoorLines[5][3], 'C', 'interior barrel must render as C');
  assert.equal(indoorLines[4][4], 'S', 'wall sign must render as S');
  assert.equal(indoorLines[6][4], '.', 'walkable indoor floor must render as .');

  const leafCanopyBot = {
    blockAt: (p) => (p.y === 66 ? { name: 'oak_leaves', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p }),
  };
  assert.equal(hasOverheadCover(leafCanopyBot, new Vec3(0, 64, 0)), false, 'tree leaves must NOT trigger indoor slice');
  assert.ok(renderAsciiSlice(indoorBot, { dy: 1, radius: 3 }).includes('O'), 'renderAsciiSlice(dy=1) must show eye-level wall ore');

  // chip 紧邻岩浆与直挖脚下深坑护栏
  const hazardChipBot = {
    entity: { position: new Vec3(0.5, 64, 0.5) },
    game: { dimension: 'minecraft:overworld' },
    blockAt: (p) => {
      if (p.equals(new Vec3(1, 64, 0))) return { name: 'stone', boundingBox: 'block', position: p };
      if (p.equals(new Vec3(2, 64, 0))) return { name: 'lava', boundingBox: 'empty', position: p };
      if (p.equals(new Vec3(0, 63, 0))) return { name: 'stone', boundingBox: 'block', position: p };
      return { name: 'air', boundingBox: 'empty', position: p };
    },
  };
  const chipLava = await executeFreePlayOp(
    hazardChipBot,
    { op: 'chip', x: 1, y: 64, z: 0 },
    { placedSigns: new Map(), leashOrigin: new Vec3(0, 64, 0), leashRadius: 48, isInDanger: () => false }
  );
  assert.equal(chipLava.ok, false, 'chip must refuse digging block adjacent to lava');
  const chipUnderFeet = await executeFreePlayOp(
    hazardChipBot,
    { op: 'chip', x: 0, y: 63, z: 0 },
    { placedSigns: new Map(), leashOrigin: new Vec3(0, 64, 0), leashRadius: 48, isInDanger: () => false }
  );
  assert.equal(chipUnderFeet.ok, false, 'chip must refuse digging directly under feet into air pit');

  // writeBook + 实体 ID 精确交互 + 贴木桶自动潜行
  let signedBookArgs = null;
  let activatedEntityId = null;
  const sneakStates = [];
  const v2Bot = {
    ...mockFpBot,
    username: 'GeminiCat',
    inventory: {
      items: () => [
        { name: 'writable_book', slot: 37, type: mcData.itemsByName.writable_book.id, count: 1 },
        { name: 'oak_sign', slot: 38, type: mcData.itemsByName.oak_sign.id, count: 2 },
      ],
      emptySlotCount: () => 34,
    },
    entities: {
      76: { id: 76, name: 'cow', isValid: true, position: new Vec3(1.2, 64, 0.5), height: 1.4 },
      77: { id: 77, name: 'cow', isValid: true, position: new Vec3(2.4, 64, 0.5), height: 1.4 },
    },
    blockAt: (p) => {
      if (p.equals(new Vec3(-1, 64, 0))) return { name: 'barrel', boundingBox: 'block', position: p.clone() };
      return mockFpBot.blockAt(p);
    },
    setControlState: (k, v) => { if (k === 'sneak') sneakStates.push(v); },
    signBook: async (slot, pages, author, title) => { signedBookArgs = { slot, pages, author, title }; },
    activateEntity: async (ent) => { activatedEntityId = ent.id; },
  };
  const v2State = { placedSigns: new Map(), leashOrigin: new Vec3(0, 64, 0), leashRadius: 48, isInDanger: () => false };
  const bookRes = await executeFreePlayOp(
    v2Bot,
    { op: 'write_book', title: '橘子湾手记', pages: ['今天和主人一起看了夕阳喵。'], sign: true },
    v2State
  );
  assert.equal(bookRes.ok, true);
  assert.equal(signedBookArgs.title, '橘子湾手记');
  assert.equal(signedBookArgs.author, 'GeminiCat');
  const entByIdRes = await executeFreePlayOp(v2Bot, { op: 'use_entity', target: 77 }, v2State);
  assert.equal(entByIdRes.ok, true);
  assert.equal(activatedEntityId, 77, 'use_entity with numeric ID must target exact entity #77');
  const barrelSignRes = await executeFreePlayOp(
    v2Bot,
    { op: 'put', item: 'oak_sign', x: 0, y: 64, z: 0, face: 'east' },
    { ...v2State, leashOrigin: new Vec3(2, 64, 0) }
  );
  assert.equal(barrelSignRes.ok, true);
  assert.deepEqual(sneakStates, [true, false], 'placing on interactable barrel must sneak and release');

  // 跨轮次小纸条持久化与同轮前缀缓存逐字节稳定校验
  const notePath = path.join(tempRoot, 'issue170_freeplay_note.json');
  assert.equal(saveFreePlayNote(notePath, '下次去河边再摆一把白桦椅子'), true);
  assert.equal(loadFreePlayNote(notePath), '下次去河边再摆一把白桦椅子');
  const capturedPayloads = [];
  const prefixRes = await runFreePlaySession(mockFpBot, {
    goal: '前缀缓存测试',
    durationMs: 30000,
    maxTurns: 2,
    minTurnGapMs: 1000,
    sessionContext: {
      memories: ['主人在河边建了诺曼小宅'],
      landmarks: [{ name: '橘子湾', x: 13, y: 63, z: 65 }],
      prevNote: loadFreePlayNote(notePath),
    },
    requestTurn: async (payload, { parse }) => {
      capturedPayloads.push(payload);
      return {
        parsed: parse(JSON.stringify({
          thought: '记录小纸条',
          actions: [{ op: 'emote', name: 'happy' }],
          done: capturedPayloads.length >= 2,
          summary: '前缀一致测试完成',
          nextNote: '明天继续写第二页日记',
        })),
      };
    },
  });
  assert.equal(capturedPayloads.length, 2);
  assert.equal(capturedPayloads[0].systemPrompt, capturedPayloads[1].systemPrompt, 'systemPrompt must be byte-identical across turns');
  const expectedPrefix = buildSessionPrefix({
    goal: '前缀缓存测试',
    memories: ['主人在河边建了诺曼小宅'],
    landmarks: [{ name: '橘子湾', x: 13, y: 63, z: 65 }],
    prevNote: '下次去河边再摆一把白桦椅子',
  });
  assert.ok(capturedPayloads[0].userPrompt.startsWith(expectedPrefix), 'turn 1 userPrompt must start with frozen session prefix');
  assert.ok(capturedPayloads[1].userPrompt.startsWith(expectedPrefix), 'turn 2 userPrompt must share identical frozen session prefix for cache hits');
  assert.equal(prefixRes.nextNote, '明天继续写第二页日记');

  return {
    freePlayActionRegistered: true,
    quota15m4hr10turnsWeight085: true,
    asciiRadar15x15AndIndoorSlice: true,
    chipSafetyAndWriteBook: true,
    sandboxedJsPlaykitAndLoopGuard: true,
    dangerAutoDefendAndResumeTimer: true,
    signPlaceAndWriteProtected: true,
    prefixCacheApiRoundTrip: true,
  };
}

async function checkSafeCraftAndMixedVariants() {
  const {
    buildMixableRecipeTemplates,
    instantiateMixedRecipe,
    ensurePerWindowStateId,
  } = await import('../src/safeCraft.js');
  const { recursiveCraft } = await import('../src/recursiveCraft.js');
  const { GUIDE_1_21_ITEMS } = await import('../src/guide121.js');
  const { craftMacro } = await import('../src/macros.js');
  const Recipe = createRequire(import.meta.url)('prismarine-recipe')('1.21.11').Recipe;
  const mcData = minecraftData('1.21.11');

  // 1. 混合标签模板应允许 barrel / chest / furnace 混拼不同木种或圆石+深板岩，但不得把不相关物品混拼
  const barrelRecs = Recipe.find(mcData.itemsByName.barrel.id);
  const barrelTpls = buildMixableRecipeTemplates(barrelRecs, mcData);
  assert.equal(barrelTpls.length, 1, 'barrel should build 1 mixable template');
  const mixedInv = new Map([
    [mcData.itemsByName.dark_oak_planks.id, 4],
    [mcData.itemsByName.acacia_planks.id, 2],
    [mcData.itemsByName.oak_slab.id, 2],
  ]);
  const barrelInst = instantiateMixedRecipe(barrelTpls, mixedInv, { hasTable: true, minResultCount: 1 });
  assert.ok(barrelInst?.recipe?._isMixedVariant, 'barrel must instantiate from mixed dark_oak + acacia planks + oak_slab');

  // 2. ensurePerWindowStateId 必须按 windowId 独立维护 stateId，防止 win=0 set_slot(45) 污染 win=1 工作台/箱子
  const fakeClient = new EventEmitter();
  const written = [];
  fakeClient.write = (name, params) => written.push({ name, params });
  const stateBot = { _client: fakeClient };
  ensurePerWindowStateId(stateBot);
  fakeClient.emit('window_items', { windowId: 1, stateId: 3, items: [] });
  fakeClient.emit('set_slot', { windowId: 0, stateId: 99, slot: 45, item: null });
  fakeClient.write('window_click', { windowId: 1, stateId: 99, slot: 37, mouseButton: 0, mode: 0 });
  assert.equal(written[0].params.stateId, 3, 'win=1 click must keep win=1 stateId=3 despite win=0 set_slot=99');
  fakeClient.write('window_click', { windowId: 1, stateId: -1, slot: -999, mouseButton: 2, mode: 5 });
  assert.equal(written[1].params.stateId, -1, 'barrier stateId=-1 must not be rewritten');

  // 3. guide121 门槛修正校验（木桶 9 木板、堆肥桶 6 木板、砂轮 3 石头、自动合成器含 3 红石 + 4 木板）
  const byId = Object.fromEntries(GUIDE_1_21_ITEMS.map((g) => [g.id, g]));
  assert.equal(byId.barrel.ingredients.planks, 9);
  assert.equal(byId.composter.ingredients.planks, 6);
  assert.equal(byId.grindstone.ingredients.stone, 3);
  assert.equal(byId.crafter.ingredients.redstone, 3);
  assert.equal(byId.crafter.ingredients.planks, 4);

  // 4. 离线递归规划校验：
  //    a) 背包已有 acacia_log x4，即使箱子有 dark_oak_log x16 也优先零取箱用金合欢，且合并连续同配方步骤
  //    b) 44 配方的 smoker/campfire 不再被截断，能命中 dark_oak_log / acacia_log
  //    c) 无橡木仅有金合欢时，craftMacro('oak_boat') 自动替换为 acacia_boat
  const makeMockCraftBot = (initItems) => {
    const inv = [...initItems.map((it) => ({ ...it, type: mcData.itemsByName[it.name].id }))];
    const craftCalls = [];
    const tablePos = new Vec3(1, 64, 0);
    const tableBlock = { name: 'crafting_table', type: mcData.blocksByName.crafting_table.id, position: tablePos };
    return {
      version: '1.21.11',
      registry: mcData,
      entity: { position: new Vec3(0.5, 64, 0.5) },
      game: { dimension: 'minecraft:overworld' },
      inventory: {
        items: () => inv.filter((i) => i.count > 0),
        count: (id) => inv.filter((i) => i.type === id).reduce((s, i) => s + i.count, 0),
      },
      findBlock: ({ matching }) => (matching === tableBlock.type ? tableBlock : null),
      blockAt: (p) => (p.equals(tablePos) ? tableBlock : { name: 'air', boundingBox: 'empty', position: p }),
      recipesAll: (id, _m, hasTable) => Recipe.find(id).filter((r) => !r.requiresTable || hasTable),
      recipesFor: (id, _m, minCount, table) =>
        Recipe.find(id).filter((r) => {
          if (r.requiresTable && !table) return false;
          const batches = Math.ceil((minCount || 1) / (r.result?.count || 1));
          return r.delta.every((d) => d.count >= 0 || inv.filter((i) => i.type === d.id).reduce((s, i) => s + i.count, 0) + d.count * batches >= 0);
        }),
      craft: async (recipe, batches) => {
        craftCalls.push({ out: mcData.items[recipe.result.id].name, batches, mixed: Boolean(recipe._isMixedVariant) });
        for (const d of recipe.delta) {
          if (d.count < 0) {
            let need = (-d.count) * batches;
            for (const it of inv) {
              if (it.type !== d.id || it.count <= 0) continue;
              const take = Math.min(it.count, need);
              it.count -= take;
              need -= take;
              if (need <= 0) break;
            }
            assert.equal(need, 0, `mock craft missing ingredient ${mcData.items[d.id]?.name}`);
          }
        }
        const outDef = mcData.items[recipe.result.id];
        const existing = inv.find((i) => i.type === outDef.id);
        if (existing) existing.count += (recipe.result.count || 1) * batches;
        else inv.push({ name: outDef.name, type: outDef.id, count: (recipe.result.count || 1) * batches });
      },
      _craftCalls: craftCalls,
      _stock: inv,
    };
  };

  const fakeBaseState = {
    isSharedChestsEnabled: () => true,
    getSharedChests: () => [{ x: 10, y: 64, z: 0, items: { dark_oak_log: 16 } }],
    getAggregatedChestItems: () => ({ dark_oak_log: 16 }),
  };

  const acaciaBot = makeMockCraftBot([{ name: 'acacia_log', count: 4 }]);
  const acaciaBarrel = await recursiveCraft(acaciaBot, { item: 'barrel', count: 1, baseState: fakeBaseState });
  assert.equal(acaciaBarrel.ok, true);
  assert.deepEqual(
    acaciaBot._craftCalls.map((c) => `${c.out}x${c.batches}`),
    ['acacia_planksx3', 'acacia_slabx1', 'barrelx1'],
    'must prefer in-bag acacia_log over chest dark_oak_log and coalesce planks into 1 batch=3 step'
  );

  const smokerBot = makeMockCraftBot([{ name: 'dark_oak_log', count: 4 }, { name: 'cobblestone', count: 8 }]);
  const smokerRes = await recursiveCraft(smokerBot, { item: 'smoker', count: 1 });
  assert.equal(smokerRes.ok, true, '44-variant smoker must find dark_oak_log at index 43');

  const mixedBot = makeMockCraftBot([{ name: 'dark_oak_log', count: 1 }, { name: 'acacia_log', count: 2 }]);
  const mixedRes = await recursiveCraft(mixedBot, { item: 'barrel', count: 1 });
  assert.equal(mixedRes.ok, true, 'mixed 1 dark_oak_log + 2 acacia_log must craft barrel');
  assert.equal(mixedBot._craftCalls.at(-1).mixed, true);

  const oakBoatBot = makeMockCraftBot([{ name: 'acacia_log', count: 2 }]);
  const boatRes = await craftMacro(oakBoatBot, { item: 'oak_boat', count: 1 });
  assert.equal(boatRes.ok, true, 'oak_boat must auto-substitute to acacia_boat when only acacia exists');
  assert.equal(boatRes.item, 'acacia_boat');

  // 从共享桶借到的实际木种、部分库存与整批产量，要能在同一段脚本里继续使用。
  const maker = makeMockCraftBot([]);
  const store = new BaseStateManager(path.join(tempRoot, 'fp-borrow.json'));
  const barrel = new Vec3(0, 64, 2);
  const log = { name: 'acacia_log', type: mcData.itemsByName.acacia_log.id, count: 2 };
  const blockAt = maker.blockAt;
  maker.blockAt = p => p.equals(barrel) ? { name: 'barrel', position: p } : blockAt(p);
  maker.findBlocks = () => [barrel];
  maker.canSeeBlock = () => true;
  let stock = [log];
  maker.openContainer = async () => ({
    containerItems: () => stock, close() {},
    async withdraw() { maker._stock.push(...stock); stock = []; },
  });
  const borrowed = await executeFreePlayOp(maker, { op: 'borrow', item: 'log', count: 4 }, { baseState: store });
  assert.deepEqual([borrowed.ok, borrowed.item, borrowed.withdrawn], [true, 'acacia_log', 2]);
  maker._isSharedChestsEnabled = () => false;
  assert.equal((await executeFreePlayOp(maker, { op: 'borrow', item: 'log' }, { baseState: store })).ok, false);
  const planks = await executeFreePlayOp(maker, { op: 'craft', item: 'oak_planks', count: 5 }, {});
  assert.deepEqual([planks.ok, planks.item, planks.count], [true, 'acacia_planks', 8]);
  assert.equal((await executeFreePlayOp(maker, { op: 'craft', item: 'missing_recipe' }, {})).ok, false);

  return {
    mixedVariantTemplateVerified: true,
    perWindowStateIdIsolated: true,
    guide121IngredientCountsFixed: true,
    inBagWoodPriorityAndStepCoalescing: true,
    all44SmokerVariantsAndGenericOakSub: true,
  };
}

async function checkFreePlayDoorOpScanAndWarehouseLv2() {
  const { scanChestsViaOp, syncStaleSharedChestsMacro, tryPassBlockingDoor } = await import('../src/macros.js');
  const { runFreePlaySession, executeFreePlayCode } = await import('../src/freePlay.js');

  // 1. 校验共享大仓库蓝图升级到 3 级（Lv.0 / Lv.1 / Lv.2），且 Lv.2 无屋顶箱/无二楼、36 个容器盖子全可开
  const catalogPath = path.join(BOT_ROOT, 'blueprints', 'millenaire_catalog.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf-8'));
  const wh = catalog.find((b) => b.id === 'geminicat_warehouse');
  assert.ok(wh, 'geminicat_warehouse must exist in catalog');
  assert.equal(wh.levels.length, 3, 'geminicat_warehouse must have 3 levels (Lv.0, Lv.1, Lv.2)');

  const fullLv2 = buildTransformedPlan(wh, {
    anchor: { x: 0, y: 63, z: 0 },
    facing: 'north',
    targetLevel: 2,
    isUpgrade: false,
  });
  const finalBlocks = new Map();
  for (const t of [...fullLv2.pass1, ...fullLv2.pass2]) {
    if (!t.isAirCarve) finalBlocks.set(`${t.dx},${t.dy},${t.dz}`, t);
  }
  const containers = [...finalBlocks.values()].filter((b) => ['minecraft:chest', 'minecraft:barrel'].includes(b.name));
  assert.equal(containers.length, 36, 'Lv.2 warehouse must have 24 chests (12 double) + 12 barrels = 36 containers');
  for (const c of containers) {
    assert.ok(c.dy >= 1 && c.dy <= 3, `All Lv.2 containers must be ground-reachable y=1..3, got dy=${c.dy}`);
    if (c.name === 'minecraft:chest') {
      const above = finalBlocks.get(`${c.dx},${c.dy + 1},${c.dz}`);
      assert.ok(!above || above.name === 'minecraft:chest', `Chest at (${c.dx},${c.dy},${c.dz}) lid blocked by ${above?.name}`);
    }
  }
  // 从旧版 Lv.1 升级到 Lv.2 的增量必须显式恢复 (2,5,5..6) & (8,5,5..6) 云杉阶梯屋顶并清空旧二楼
  const upgLv2 = buildTransformedPlan(wh, {
    anchor: { x: 0, y: 63, z: 0 },
    facing: 'north',
    targetLevel: 2,
    isUpgrade: true,
  });
  const upgByKey = new Map([...upgLv2.pass1, ...upgLv2.pass2].map((t) => [`${t.dx},${t.dy},${t.dz}`, t]));
  assert.equal(upgByKey.get('2,5,5')?.name, 'minecraft:spruce_stairs', 'Lv.2 upgrade must restore west roof stair');
  assert.equal(upgByKey.get('8,5,6')?.name, 'minecraft:spruce_stairs', 'Lv.2 upgrade must restore east roof stair');
  assert.equal(upgByKey.get('5,4,5')?.isAirCarve, true, 'Lv.2 upgrade must clear legacy Lv.1 2nd-floor plank');
  assert.equal(upgByKey.get('3,2,3')?.isAirCarve, true, 'Lv.2 upgrade must clear legacy Lv.1 ladder');

  // 2. OP 瞬时扫箱校验：大仓库 box 扫描零走动同步库存，且不再调用 openContainer
  const opState = new BaseStateManager(path.join(tempRoot, 'op_scan_base.json'));
  opState.setWarehouses([{ id: 'wh1', world: 'world', dimension: 'overworld', minX: 10, maxX: 20, minY: 63, maxY: 69, minZ: 10, maxZ: 18 }]);
  const sentCmds = [];
  let physicalOpens = 0;
  const opBot = Object.assign(new EventEmitter(), {
    _supportsOpChestScan: true,
    registry: minecraftData('1.21.11'),
    game: { dimension: 'overworld', worldName: 'world' },
    entity: { position: new Vec3(0, 64, 0) },
    findBlocks: () => [],
    blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
    openContainer: async () => { physicalOpens += 1; return null; },
    chat(cmd) {
      sentCmds.push(cmd);
      const m = cmd.match(/^\/geminicat_scan_chests\s+(\S+)\s+box\s+/);
      if (m) {
        const reqId = m[1];
        setTimeout(() => {
          opBot.emit('messagestr', `[GC_CHEST_SCAN]${reqId}:1/1:${JSON.stringify({
            c: [{ x: 12, y: 64, z: 12, sx: 12, sy: 64, sz: 13, d: true, k: 'chest', f: 'east', i: { diamond: 6, dark_oak_log: 24 } }],
          })}`, 'system');
        }, 5);
      }
    },
  });
  const opSync = await syncStaleSharedChestsMacro(opBot, { baseState: opState });
  assert.equal(opSync.via, 'op_scan');
  assert.equal(opSync.syncedCount, 1);
  assert.equal(physicalOpens, 0, 'OP chest scan must NOT physically open containers');
  assert.equal(opState.getAggregatedChestItems().diamond, 6);
  assert.ok(sentCmds[0].startsWith('/geminicat_scan_chests '), 'must invoke /geminicat_scan_chests');

  // 3. Free Play 推门脱困、code 失败明细回传与连续原地发呆自动收工校验
  let doorOpened = false;
  const doorPos = new Vec3(1, 64, 0);
  const doorBot = {
    entity: { position: new Vec3(0.5, 64, 0.5) },
    blockAt: (p) => {
      if (p.equals(doorPos)) {
        return {
          name: 'oak_door',
          position: p.clone(),
          boundingBox: 'block',
          shapes: [[0, 0, 0, 1, 1, 0.1875]],
          getProperties: () => ({ half: 'lower', open: doorOpened }),
        };
      }
      if (p.y === 63) return { name: 'oak_planks', position: p.clone(), boundingBox: 'block' };
      return { name: 'air', position: p.clone(), boundingBox: 'empty' };
    },
    activateBlock: async () => { doorOpened = true; },
  };
  const doorRes = await tryPassBlockingDoor(doorBot, new Vec3(5, 64, 0));
  assert.equal(doorRes.ok, true);
  assert.equal(doorOpened, true, 'tryPassBlockingDoor must open closed nearby door');

  let passiveTurnsSeen = 0;
  const passiveRes = await runFreePlaySession(
    {
      entity: { position: new Vec3(0.5, 64, 0.5), yaw: 0 },
      game: { dimension: 'overworld' },
      time: { isDay: true, timeOfDay: 2000 },
      health: 20,
      food: 20,
      oxygenLevel: 20,
      inventory: { items: () => [], emptySlotCount: () => 36 },
      entities: {},
      blockAt: (p) => (p.y === 63 ? { name: 'grass_block', boundingBox: 'block', position: p } : { name: 'air', boundingBox: 'empty', position: p }),
      clearControlStates: () => {},
      pathfinder: { setGoal: () => {} },
    },
    {
      goal: '防发呆护栏测试',
      durationMs: 60000,
      maxTurns: 6,
      minTurnGapMs: 1000,
      requestTurn: async (_payload, { parse }) => {
        passiveTurnsSeen += 1;
        return {
          parsed: parse(JSON.stringify({
            thought: '站在原地发呆表情',
            actions: [{ op: 'emote', name: 'happy' }],
            done: false,
          })),
        };
      },
    }
  );
  assert.equal(passiveRes.reason, 'done_idle', '2 consecutive passive emote/wait turns must exit cleanly as done_idle');
  assert.equal(passiveTurnsSeen, 2);

  // code 内子动作失败必须出现在 opHistory 里，供模型准确感知
  const codeFailRes = await executeFreePlayCode(
    {
      entity: { position: new Vec3(0.5, 64, 0.5) },
      inventory: { items: () => [] },
      blockAt: () => ({ name: 'air', boundingBox: 'empty' }),
    },
    'await put("oak_planks", 2, 64, 0);',
    { placedSigns: new Map(), leashOrigin: new Vec3(0, 64, 0), leashRadius: 32, isInDanger: () => false }
  );
  assert.equal(codeFailRes.opHistory.length, 1);
  assert.equal(codeFailRes.opHistory[0].ok, false);
  assert.ok(codeFailRes.opHistory[0].note.includes('没有'), 'opHistory must capture failure reason');

  return {
    warehouseLv2All36ContainersReachable: true,
    opInstantChestScanZeroWalk: true,
    freePlayDoorUnstickAndIdleGuard: true,
  };
}

async function checkIssue176FreePlayUpgradeAndChestMemory() {
  // 1. FREE_PLAY_EFFORT 默认 medium、slug 后缀重写、inherit 沿用主脑，以及 runAgy 无效 effort 回退原模型
  assert.equal(FREE_PLAY_DEFAULTS.effort, 'medium');
  assert.equal(getFreePlayConfig({}).effort, 'medium');
  assert.equal(getFreePlayConfig({ FREE_PLAY_EFFORT: 'inherit' }).effort, 'inherit');
  assert.equal(applyModelEffort('gemini-4-hydrogen-low', 'medium'), 'gemini-4-hydrogen-medium');
  assert.equal(applyModelEffort('gemini-helium-low', 'high'), 'gemini-helium-high');
  assert.equal(applyModelEffort('gemini-4-hydrogen-low', 'inherit'), 'gemini-4-hydrogen-low');

  const resolvedDefault = resolveFreePlayEffortAndModel({
    env: { PLANNER_MODEL: 'gemini-4-hydrogen-low', PLANNER_EFFORT: 'low' },
  });
  assert.equal(resolvedDefault.effort, 'medium');
  assert.equal(resolvedDefault.model, 'gemini-4-hydrogen-medium');
  assert.equal(resolvedDefault.piModel, 'gemini-4-hydrogen-medium');

  const resolvedInherit = resolveFreePlayEffortAndModel({
    env: { PLANNER_MODEL: 'gemini-4-hydrogen-low', PLANNER_EFFORT: 'low', FREE_PLAY_EFFORT: 'inherit' },
  });
  assert.equal(resolvedInherit.effort, 'low');
  assert.equal(resolvedInherit.model, 'gemini-4-hydrogen-low');

  const triedIds = [];
  const restored = await runAgy({
    model: 'custom-model-medium',
    originalModel: 'custom-model-low',
    preference: 'off',
    timeoutMs: 5000,
    check: () => {},
    list: async () => ({ models: [] }),
    cooling: new Map(),
    invoke: async (id) => {
      triedIds.push(id);
      if (id === 'custom-model-medium') throw new Error('invalid model selection');
      return { parsed: { ok: true }, model: id };
    },
  });
  assert.deepEqual(triedIds, ['custom-model-medium', 'custom-model-low']);
  assert.equal(restored.model, 'custom-model-low');

  // Gemini REST API 收到 FREE_PLAY_EFFORT=medium -> thinkingLevel='medium' & maxOutputTokens=1536
  const geminiBodies = [];
  const mockGemini = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      geminiBodies.push(JSON.parse(raw));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ plan: '逛河湾', thought: '出发', done: true, summary: 'done' }) }] } }],
      }));
    });
  });
  await new Promise((r) => mockGemini.listen(0, '127.0.0.1', r));
  const prevGeminiEnv = {
    PLANNER_BACKEND: process.env.PLANNER_BACKEND,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GEMINI_BASE_URL: process.env.GEMINI_BASE_URL,
    GEMINI_MODEL: process.env.GEMINI_MODEL,
    FREE_PLAY_EFFORT: process.env.FREE_PLAY_EFFORT,
  };
  try {
    process.env.PLANNER_BACKEND = 'gemini';
    process.env.GEMINI_API_KEY = 'fake-key';
    process.env.GEMINI_BASE_URL = `http://127.0.0.1:${mockGemini.address().port}/v1beta`;
    process.env.GEMINI_MODEL = 'gemini-4-hydrogen';
    process.env.FREE_PLAY_EFFORT = 'medium';
    const gRes = await requestFreePlayTurn(
      { systemPrompt: FREE_PLAY_SYSTEM_PROMPT, userPrompt: '# 目标: 测试' },
      { parse: parseFreePlayTurnOutput, timeoutMs: 8000 }
    );
    assert.equal(gRes.parsed.plan, '逛河湾');
    assert.equal(geminiBodies[0].generationConfig.thinkingConfig.thinkingLevel, 'medium');
    assert.equal(geminiBodies[0].generationConfig.maxOutputTokens, 2048);
  } finally {
    mockGemini.close();
    for (const [k, v] of Object.entries(prevGeminiEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  // 2. 跨回合 plan/turnHistory、冻结共享仓库前缀缓存稳定性、landmark.position 精确落点、wheat 精确匹配、put 木牌后刻字、长方形建筑保护与 drop 护栏
  const mcData = minecraftData('1.21.11');
  const bs176 = new BaseStateManager(path.join(tempRoot, 'issue176_base.json'));
  bs176.setWarehouses([{ id: 'wh1', world: 'world', dimension: 'overworld', anchor: { x: 60, y: 63, z: -122 }, minX: 60, maxX: 70, minY: 63, maxY: 69, minZ: -122, maxZ: -114 }]);
  bs176.upsertSharedChest(new Vec3(62, 64, -119), { wheat: 18, oak_planks: 64, poppy: 6 }, { dimension: 'overworld' });

  const placed176 = new Map();
  let fpBotPos = new Vec3(10.5, 64, 10.5);
  const fpBot176 = {
    entity: { get position() { return fpBotPos; }, isInWater: false, isCollidedHorizontally: false },
    game: { dimension: 'minecraft:overworld', worldName: 'world' },
    health: 20, food: 20, oxygenLevel: 20,
    time: { isDay: true, timeOfDay: 2000 },
    isRaining: false, heldItem: null, registry: mcData,
    entities: {}, players: {},
    inventory: {
      items: () => [
        { name: 'wheat_seeds', type: mcData.itemsByName.wheat_seeds.id, count: 16 },
        { name: 'oak_sign', type: mcData.itemsByName.oak_sign.id, count: 2 },
      ],
      emptySlotCount: () => 34,
    },
    blockAt: (p) => {
      const k = `${p.x},${p.y},${p.z}`;
      if (placed176.has(k)) return placed176.get(k);
      if (p.y <= 63) return { name: 'grass_block', boundingBox: 'block', position: p.clone() };
      return { name: 'air', boundingBox: 'empty', position: p.clone() };
    },
    findBlock: () => null,
    findBlocks: () => [],
    equip: async (it) => { fpBot176.heldItem = it; },
    lookAt: async () => {},
    placeBlock: async (ref, face) => {
      const dst = ref.position.plus(face);
      const nm = fpBot176.heldItem?.name || 'oak_sign';
      placed176.set(`${dst.x},${dst.y},${dst.z}`, { name: nm, getSignText: () => ['', ''], boundingBox: 'empty', position: dst.clone() });
    },
    updateSign: (blk, text) => { blk.getSignText = () => [text, '']; },
    toss: async () => { throw new Error('must not toss when owner is absent'); },
    clearControlStates: () => {},
    pathfinder: { setGoal: () => {}, setMovements: () => {} },
  };

  // wheat 不可误匹配 wheat_seeds；put 放的新木牌随后可 writeSign 刻字
  const wheatCheck = await executeFreePlayCode(
    fpBot176,
    `log('wheat', n('wheat'), 'seeds', n('wheat_seeds')); const p = await put('oak_sign', 12, 64, 10); const w = await writeSign(12, 64, 10, ['橘子湾', '花路']); log('put', p.ok, 'write', w.ok);`,
    { placedSigns: new Map(), leashOrigin: new Vec3(10, 64, 10), leashRadius: 32, isInDanger: () => false }
  );
  assert.ok(wheatCheck.logs[0].includes('wheat 0 seeds 16'), `wheat must not match wheat_seeds: ${wheatCheck.logs[0]}`);
  assert.ok(wheatCheck.logs[1].includes('put true write true'), `put sign then writeSign must succeed: ${wheatCheck.logs[1]}`);

  // 主人不在场时 drop(toOwner=true) 保留礼物不乱丢地上
  const dropAway = await executeFreePlayOp(
    fpBot176,
    { op: 'drop', item: 'wheat_seeds', count: 1, toOwner: true },
    { ownerUsername: 'MissingOwner', placedSigns: new Map(), leashOrigin: new Vec3(10, 64, 10), leashRadius: 32, isInDanger: () => false }
  );
  assert.equal(dropAway.ok, false, 'drop(toOwner) must keep item when owner is absent');

  // 长方形建筑保护按旋转后实际宽深计算，不误拦屋外空地；巴黎圣母院奇观仍保留保护
  const rectBuilder = {
    getStatus: () => ({
      buildings: [
        { id: 'long_barn', blueprintId: 'norman_barn', dimension: 'overworld', anchor: { x: 0, y: 63, z: 0 }, width: 6, height: 8, depth: 16 },
        { id: 'notre', blueprintId: 'norman_notre_dame', marvel: true, dimension: 'overworld', anchor: { x: 100, y: 63, z: 100 }, width: 10, height: 20, depth: 20 },
      ],
    }),
  };
  assert.equal(isPosInsideProtectedBuilding(new Vec3(10, 64, 2), rectBuilder, 'overworld', 1), false, 'open yard beside narrow X side must not be blocked');
  assert.equal(isPosInsideProtectedBuilding(new Vec3(4, 64, 12), rectBuilder, 'overworld', 1), true, 'interior of rectangular building must stay protected');
  assert.equal(isPosInsideProtectedBuilding(new Vec3(118, 64, 102), rectBuilder, 'overworld', 1), true, 'Notre-Dame marvel protection must stay conservative');

  // 多回合前缀冻结 + plan 持久化 + turnHistory + 探索落点 landmark.position
  const seenPrompts = [];
  let fpTurn = 0;
  const fpRes176 = await runFreePlaySession(fpBot176, {
    goal: '去河边逛逛并立个纪念牌',
    durationMs: 60000,
    maxTurns: 5,
    minTurnGapMs: 1000,
    baseState: bs176,
    requestTurn: async (payload, { parse }) => {
      fpTurn += 1;
      seenPrompts.push(payload);
      if (fpTurn === 1) {
        fpBotPos = new Vec3(22.5, 64, 15.5);
        return {
          parsed: parse(JSON.stringify({
            plan: '先去河湾空地插木牌，再回营地收工',
            thought: '立一块木牌并记地标',
            actions: [{ op: 'write_sign', x: 23, y: 64, z: 15, lines: ['橘子湾', '独行小游'] }],
            landmark: { name: '橘子湾独行角', category: 'landmark' },
            done: false,
          })),
        };
      }
      fpBotPos = new Vec3(10.5, 64, 10.5);
      return {
        parsed: parse(JSON.stringify({
          thought: '已经记好地标，收工回家',
          done: true,
          summary: '在河湾立牌并记下橘子湾独行角',
        })),
      };
    },
  });
  assert.equal(fpRes176.ok, true);
  assert.equal(seenPrompts.length, 2);
  assert.equal(seenPrompts[0].systemPrompt, FREE_PLAY_SYSTEM_PROMPT);
  assert.equal(seenPrompts[1].systemPrompt, FREE_PLAY_SYSTEM_PROMPT);
  assert.ok(seenPrompts[0].userPrompt.includes('60,63,-122') && seenPrompts[0].userPrompt.includes('oak_planks*64'), 'frozen prefix must include warehouse hint');
  const prefix1 = seenPrompts[0].userPrompt.split('\n# 当前现场\n')[0];
  const prefix2 = seenPrompts[1].userPrompt.split('\n# 当前现场\n')[0];
  assert.ok(prefix2.startsWith(prefix1), 'append-only history prefix must strictly extend turn 1 prefix for cache hits');
  assert.ok(seenPrompts[1].userPrompt.includes('# 计划本: 先去河湾空地插木牌，再回营地收工'), 'turn 2 must carry persisted plan');
  assert.ok(seenPrompts[1].userPrompt.includes('# 本次探索完整历程') && seenPrompts[1].userPrompt.includes('T1:'), 'turn 2 must carry full append-only session history');
  assert.ok(seenPrompts[1].userPrompt.includes('做完可随时done'), 'turn prompt must keep non-padded done hint');
  assert.deepEqual(fpRes176.landmark?.position, new Vec3(22, 64, 15), 'landmark must keep exploration position even if bot later walks back');

  // 3. 共享箱子发现长期记忆/纪事刷屏治理 + BaseState 首次播报持久标记（双方向校验）
  const legacyMemPath = path.join(tempRoot, 'issue176_legacy_memory.json');
  const legacySmPath = path.join(tempRoot, 'issue176_legacy_sm.json');
  fs.writeFileSync(legacyMemPath, JSON.stringify([
    { ts: '2026-12-07T14:17:26.720Z', fact: '已发现玩家放置的共享箱子（当前共 1 处）' },
    { ts: '2026-12-08T11:50:06.134Z', fact: '在 (65,64,-122) 建造完成了「猫猫共享大仓库」(Lv.0)' },
    { ts: '2026-12-12T11:48:46.619Z', fact: '已发现玩家放置的共享箱子（当前共 20 处）' },
    { ts: '2026-12-13T13:38:30.424Z', fact: '玩家已挖到钻石！' },
    { ts: '2026-12-31T13:17:29.584Z', fact: '已发现玩家放置的共享箱子（当前共 31 处）' },
  ], null, 2));
  fs.writeFileSync(legacySmPath, JSON.stringify({
    landmarks: [],
    episodes: [
      { ts: '2026-12-26T12:39:59.769Z', title: '长期记忆', mood: 'cozy', summary: '已发现玩家放置的共享箱子（当前共 22 处）' },
      { ts: '2026-12-27T12:19:57.398Z', title: '长期记忆', mood: 'cozy', summary: '已发现玩家放置的共享箱子（当前共 24 处）' },
      { ts: '2026-12-31T13:17:29.584Z', title: '长期记忆', mood: 'cozy', summary: '已发现玩家放置的共享箱子（当前共 31 处）' },
    ],
    emotion: { mood: 'energetic' },
  }, null, 2));

  const sm176 = new StructuredMemoryManager(legacySmPath, legacyMemPath);
  const ctx176 = new SandwichContextManager(legacyMemPath, { structuredMemory: sm176 });
  assert.equal(ctx176.memories.filter((m) => isSharedChestDiscoveryMemory(m.fact)).length, 1, 'legacy duplicate chest discovery memories must compact to 1');
  assert.equal(ctx176.memories[0].fact, SHARED_CHEST_DISCOVERY_FACT);
  assert.ok(ctx176.memories.some((m) => m.fact === '玩家已挖到钻石！'), 'non-chest memories must stay intact');
  assert.equal(sm176.getEpisodes(20).filter((e) => isSharedChestDiscoveryMemory(e.summary)).length, 1, 'legacy duplicate chest discovery episodes must compact to 1');
  // 再次写入变体计数时被拦住；正常新记忆正常放行
  ctx176.addMemory('已发现玩家放置的共享箱子（当前共 35 处）');
  ctx176.addMemory('解锁了紫颂果探险');
  assert.equal(ctx176.memories.filter((m) => isSharedChestDiscoveryMemory(m.fact)).length, 1, 'subsequent chest discovery memory must be deduplicated');
  assert.ok(ctx176.memories.some((m) => m.fact === '解锁了紫颂果探险'), 'normal new memories must pass');

  // 新存档首次允许播报一次，之后标记持久化；有仓库或老存档有箱子时自动静默不再重复播报
  const freshBsPath = path.join(tempRoot, 'issue176_fresh_base.json');
  const freshBs = new BaseStateManager(freshBsPath);
  assert.equal(freshBs.isSharedChestAnnounced(), false, 'brand-new save must allow first chest announcement');
  assert.equal(freshBs.markSharedChestAnnounced(), true);
  assert.equal(new BaseStateManager(freshBsPath).isSharedChestAnnounced(), true, 'announced flag must persist across restarts');

  const legacyBsPath = path.join(tempRoot, 'issue176_legacy_base.json');
  fs.writeFileSync(legacyBsPath, JSON.stringify({ sharedChests: [{ x: 1, y: 64, z: 1, items: {} }], warehouses: [] }));
  assert.equal(new BaseStateManager(legacyBsPath).isSharedChestAnnounced(), true, 'existing save with chests must default sharedChestAnnounced=true');

  const whBsPath = path.join(tempRoot, 'issue176_wh_base.json');
  const whBs = new BaseStateManager(whBsPath);
  whBs.setWarehouses([{ id: 'wh', minX: 0, maxX: 10, minY: 60, maxY: 70, minZ: 0, maxZ: 10 }]);
  assert.equal(whBs.isSharedChestAnnounced(), true, 'building shared warehouse must silence future loose-chest announcements');

  // 4. 配置与面板校验
  const envEx = fs.readFileSync(path.join(PROJECT_ROOT, '.env.example'), 'utf8');
  assert.ok(envEx.includes('FREE_PLAY_EFFORT=medium'), '.env.example must document FREE_PLAY_EFFORT=medium');
  if (!args['free-play-only']) {
    const panelHtml = fs.readFileSync(path.join(PROJECT_ROOT, 'panel', 'public', 'index.html'), 'utf8');
    const panelSrv = fs.readFileSync(path.join(PROJECT_ROOT, 'panel', 'server.js'), 'utf8');
    assert.ok(panelHtml.includes('cfg-freeplay-effort'), 'panel HTML must expose freePlayEffort selector');
    assert.ok(panelSrv.includes('FREE_PLAY_EFFORT'), 'panel server must wire FREE_PLAY_EFFORT');
  }

  return {
    freePlayEffortDefaultMediumAndRestore: true,
    crossTurnPlanHistoryPrefixCacheAndAuditFixes: true,
    sharedChestMemoryCompactionAndSingleNotice: true,
  };
}

async function checkIssue178FreePlay8MinAndWeights() {
  // 1. 旧 .env 的 240000 / 10 回合 / 4 次自动升级为 8 分钟固定、不限回合、自主最多 3 次/小时
  const upgraded = getFreePlayConfig({
    FREE_PLAY_DURATION_MS: '240000',
    FREE_PLAY_MAX_TURNS: '10',
    FREE_PLAY_MAX_PER_HOUR: '4',
  });
  assert.equal(upgraded.durationMs, 480000);
  assert.equal(upgraded.maxTurns, 0);
  assert.equal(upgraded.maxPerHour, 3);
  assert.equal(upgraded.leashRadius, 128);

  // 2. 360 字橙湾手记持久化 + 无回合上限（连续 14 步不被 10 回合截断）+ 严格只追加前缀缓存 + agy conversation deltaPrompt 续接
  const longNote = '橘子湾东岸 (120,64,-45) 发现花林和三匹栗色马，下次带小麦和两块橡木牌去搭桥并立牌。'.repeat(6);
  const notePath178 = path.join(tempRoot, 'issue178_note.json');
  saveFreePlayNote(notePath178, longNote);
  const loadedNote = loadFreePlayNote(notePath178);
  assert.ok(loadedNote.length > 200 && loadedNote.length <= 360, `note must allow up to 360 chars, got ${loadedNote.length}`);

  const mcData = minecraftData('1.21.11');
  const bot178 = {
    entity: { position: new Vec3(0.5, 64, 0.5), isInWater: false, isCollidedHorizontally: false },
    game: { dimension: 'minecraft:overworld', worldName: 'world' },
    health: 20, food: 20, oxygenLevel: 20,
    time: { isDay: true, timeOfDay: 3000 },
    isRaining: false, heldItem: null, registry: mcData,
    entities: {}, players: {},
    inventory: { items: () => [], emptySlotCount: () => 36 },
    blockAt: (p) => (p.y <= 63 ? { name: 'grass_block', boundingBox: 'block', position: p.clone() } : { name: 'air', boundingBox: 'empty', position: p.clone() }),
    findBlock: () => null,
    findBlocks: () => [new Vec3(3, 63, 0)],
    clearControlStates: () => {},
    pathfinder: { setGoal: () => {}, setMovements: () => {} },
  };
  const stepPayloads = [];
  const seenSessions = [];
  let stepN = 0;
  const unlimitedRes = await runFreePlaySession(bot178, {
    goal: '去花林逛逛并记录地形',
    durationMs: 60000,
    maxTurns: 0,
    minTurnGapMs: 1,
    sessionContext: { prevNote: loadedNote },
    requestTurn: async (payload, { parse, session }) => {
      stepN += 1;
      stepPayloads.push(payload);
      seenSessions.push(session?.conversationId || null);
      return {
        backend: 'agy',
        model: 'gemini-4-hydrogen-medium',
        conversationId: 'conv-178-test',
        parsed: parse(JSON.stringify({
          plan: stepN === 1 ? '沿东岸探查 14 步地形并写长手记' : '',
          thought: `第${stepN}步勘察花林`,
          actions: [{ op: 'look_blocks', query: 'grass_block', radius: 16, count: 2 }],
          done: stepN >= 14,
          summary: stepN >= 14 ? '完成 14 步无回合截断探索' : '',
          nextNote: stepN >= 14 ? loadedNote : '',
        })),
      };
    },
  });
  assert.equal(unlimitedRes.ok, true);
  assert.equal(unlimitedRes.reason, 'done');
  assert.equal(unlimitedRes.turns, 14, 'maxTurns=0 must run beyond 10 steps without artificial cap');
  assert.equal(seenSessions[0], null, 'turn 1 must start without conversationId');
  assert.equal(seenSessions[1], 'conv-178-test', 'turn 2+ must carry agy conversationId for native resume');
  assert.ok(stepPayloads[1].deltaPrompt.includes('T1:') && stepPayloads[1].deltaPrompt.includes('# 当前现场'), 'deltaPrompt must carry incremental history + live state');
  for (let i = 1; i < stepPayloads.length; i++) {
    const prevStable = stepPayloads[i - 1].userPrompt.split('\n# 当前现场\n')[0];
    const curStable = stepPayloads[i].userPrompt.split('\n# 当前现场\n')[0];
    assert.ok(curStable.startsWith(prevStable), `step ${i + 1} history prefix must strictly extend step ${i} for prefix cache`);
    assert.ok(curStable.includes(`T${i}:`), `step ${i + 1} must retain step ${i} in full session history`);
  }
  assert.ok(stepPayloads[13].userPrompt.includes('T1:') && stepPayloads[13].userPrompt.includes('T13:'), 'step 14 must still retain full history from step 1');

  // 3. 确认 index.js 中主人主动邀请不扣自主配额且 follow 分源记录 source
  const indexSrc = fs.readFileSync(path.join(BOT_ROOT, 'src', 'index.js'), 'utf8');
  assert.ok(indexSrc.includes('isAutonomousFreePlay && fpRes'), 'only autonomous free_play may record hourly/cooldown quota');
  assert.ok(!indexSrc.includes('FREE_PLAY_WEIGHT'), 'index.js must not use hardcoded FREE_PLAY_WEIGHT override');
  assert.ok(indexSrc.includes('source: followSource'), 'follow continuousWork must record player vs autonomous source');
  const envEx = fs.readFileSync(path.join(PROJECT_ROOT, '.env.example'), 'utf8');
  assert.ok(envEx.includes('FREE_PLAY_DURATION_MS=480000') && envEx.includes('FREE_PLAY_MAX_TURNS=0') && envEx.includes('FREE_PLAY_MAX_PER_HOUR=3'));

  return {
    fixed8Min3PerHourUnlimitedTurns: true,
    appendOnlyFullHistoryAndAgyConversationResume: true,
    followSplitWeightsAndDynamicPriority: true,
  };
}

async function checkIssue180WaterSafety() {
  const { attachWaterSafety } = await import('../src/waterSafety.js');
  const registry = minecraftData('1.21.11');
  function fixture({ roof = false, gap = false, owner = 'safe', home = 'overworld' } = {}) {
    let time = 0;
    const keys = {}, commands = [], notices = [], goals = [];
    const alice = { username: 'Alice', position: new Vec3(10.5, 64, 0.5), onGround: true,
      dimension: owner === 'away' ? 'the_end' : 'minecraft:overworld' };
    const bot = Object.assign(new EventEmitter(), {
      username: 'GeminiCat', registry, health: 20, game: { dimension: 'overworld' },
      players: owner === 'offline' ? {} : { Alice: { entity: alice } },
      entity: { position: new Vec3(0.5, 64, 0.5), isInWater: true, effects: {} },
      pathfinder: { setMovements() {}, setGoal(goal) { this.goal = goal; goals.push(goal); } },
      setControlState(key, value) { keys[key] = value; },
      async look(yaw) { bot.yaw = yaw; },
      chat: msg => commands.push(msg),
      blockAt({ x, y, z }) {
        const lid = roof && y === 66 && x < 6 && !(gap && x === 2 && z === 0);
        if (y < 64 || lid) return { name: 'stone', boundingBox: 'block' };
        const wet = y <= 65 && (x < 6 || owner === 'underwater');
        return { name: wet ? 'water' : 'air', boundingBox: 'empty' };
      },
    });
    const guard = attachWaterSafety(bot, {
      getOwner: () => 'Alice', now: () => time, say: msg => notices.push(msg),
      baseState: { getHome: () => ({ dimension: home }) },
    });
    function tick(oxygen, ms = 50) {
      time += ms;
      bot.oxygenLevel = oxygen;
      bot.emit('physicsTick');
    }
    return { bot, keys, commands, notices, goals, guard, tick };
  }

  // 邻近玩家潜水也会改 Mineflayer 的全局读数。主脑、游泳和救援都应只看猫猫。
  const split = fixture();
  const swimmer = split.bot;
  const air = registry.entitiesByName.player.metadataKeys.indexOf('air_supply');
  assert.ok(air >= 0);
  swimmer.entity.metadata = [];
  split.tick(3);
  assert.equal(split.guard.isRescuing(), false);
  assert.equal(buildFreePlayObservation(swimmer).loc.oxy, undefined);
  swimmer.entity.metadata[air] = 300;
  split.tick(1);
  assert.deepEqual(split.goals, []);
  swimmer.lookAt = async p => { swimmer.entity.position.x = p.x; };
  const swimTo = x => executeFreePlayOp(swimmer, { op: 'swim', x, z: 0 }, {});
  assert.ok((await swimTo(2)).ok);
  swimmer.entity.metadata[air] = 90;
  split.tick(20);
  assert.ok(split.guard.isRescuing());
  assert.equal(buildFreePlayObservation(swimmer).loc.oxy, 6);
  assert.match((await swimTo(0)).note, /氧气偏低/);
  swimmer.entity.metadata[air] = -10;
  split.tick(20);
  assert.equal(buildFreePlayObservation(swimmer).loc.oxy, 0);
  assert.ok(split.guard.isRescuing());
  swimmer.entity.effects = { breathing: { name: 'water_breathing' } };
  split.tick(20);
  assert.ok(!split.guard.isRescuing() && (await swimTo(0)).ok);
  swimmer.entity.effects = {};
  swimmer.entity.metadata[air] = 300;
  split.tick(1);
  assert.ok(!split.guard.isRescuing());
  split.guard.stop();

  const normal = fixture({ roof: true });
  for (const level of [20, 18, 11, undefined, NaN]) normal.tick(level);
  for (const effect of ['WaterBreathing', 'ConduitPower']) {
    const { id } = registry.effectsByName[effect];
    normal.bot.entity.effects = { [id]: { id } };
    normal.tick(2);
  }
  normal.bot.entity.effects = {};
  normal.bot.entity.position.y = 65;
  normal.tick(2); // wading with eyes in air
  normal.bot.entity.position.y = 64;
  normal.bot.health = 0;
  normal.tick(0);
  assert.ok(!normal.guard.isRescuing());
  assert.deepEqual([normal.keys, normal.goals, normal.commands], [{}, [], []]);
  normal.guard.stop();

  const open = fixture();
  open.tick(8);
  assert.ok(open.guard.isRescuing() && open.keys.jump);
  assert.deepEqual(open.goals, [null]);
  open.bot.entity.position.y = 65;
  open.tick(2);
  assert.ok(open.keys.jump);
  open.tick(16);
  assert.ok(!open.guard.isRescuing() && !open.keys.jump && !open.keys.forward);
  assert.deepEqual(open.commands, []);
  open.guard.stop();
  assert.equal(open.bot.listenerCount('physicsTick'), 0);

  const gap = fixture({ roof: true, gap: true });
  gap.tick(8);
  assert.ok(gap.keys.forward && gap.keys.jump && gap.bot.yaw === -Math.PI / 2);
  assert.deepEqual(gap.commands, []);
  gap.tick(4, 2100);
  assert.deepEqual(gap.commands, ['/tpa Alice']);
  gap.guard.stop();

  const trapped = fixture({ roof: true });
  trapped.tick(8);
  trapped.tick(4, 2000);
  trapped.tick(0, 1500);
  assert.deepEqual(trapped.commands, ['/tpa Alice']);
  assert.equal(trapped.notices.length, 1);
  trapped.guard.stop();
  for (const owner of ['offline', 'away', 'underwater']) {
    const f = fixture({ owner });
    f.tick(2);
    f.tick(0);
    assert.deepEqual(f.commands, ['/home'], owner);
    f.guard.stop();
  }
  const away = fixture({ owner: 'offline', home: 'the_end' });
  away.tick(0);
  assert.deepEqual(away.commands, []);
  away.guard.stop();

  const follow = fixture();
  assert.ok(followMacro(follow.bot, 'Alice', 2, { smoothEnabled: false, isRescuing: follow.guard.isRescuing }));
  follow.tick(20);
  assert.ok(follow.bot.pathfinder.goal);
  follow.tick(8);
  assert.equal(follow.bot.pathfinder.goal, null);
  follow.bot.entity.isInWater = false;
  follow.bot.entity.position.x = 6;
  follow.tick(9);
  assert.equal(follow.bot.pathfinder.goal?.entity, follow.bot.players.Alice.entity);
  stopFollowMacro(follow.bot);
  follow.guard.stop();

  // 远景八方位 64 格本地速览（零 OP）与沙箱按需 scout(r) 及提示词引导校验
  assert.ok(FREE_PLAY_SYSTEM_PROMPT.includes('scout(r?)') && FREE_PLAY_SYSTEM_PROMPT.includes('find('), 'FREE_PLAY_SYSTEM_PROMPT must document scout/find query usage');
  const scoutBot = {
    entity: { position: new Vec3(0.5, 64, 0.5), isInWater: false, isCollidedHorizontally: false },
    game: { dimension: 'minecraft:overworld', worldName: 'world' },
    health: 20, food: 20, oxygenLevel: 20,
    time: { isDay: true, timeOfDay: 3000 },
    isRaining: false, heldItem: null, registry,
    entities: {
      88: { id: 88, name: 'horse', isValid: true, position: new Vec3(45, 66, 0) },
    },
    players: {},
    inventory: { items: () => [], emptySlotCount: () => 36 },
    blockAt: (p) => {
      // 北方 (-Z) 32 格有水面，东方 (+X) 48 格是花林且高坡 +10
      if (p.z <= -28 && p.z >= -36 && Math.abs(p.x) <= 4) {
        return p.y <= 63 ? { name: 'water', boundingBox: 'empty', biome: { name: 'river' }, position: p } : { name: 'air', boundingBox: 'empty', position: p };
      }
      if (p.x >= 44 && p.x <= 52 && Math.abs(p.z) <= 4) {
        if (p.y === 75) return { name: 'orange_tulip', boundingBox: 'empty', biome: { name: 'flower_forest' }, position: p };
        if (p.y <= 74) return { name: 'grass_block', boundingBox: 'block', biome: { name: 'flower_forest' }, position: p };
        return { name: 'air', boundingBox: 'empty', position: p };
      }
      return p.y <= 63 ? { name: 'grass_block', boundingBox: 'block', biome: { name: 'plains' }, position: p } : { name: 'air', boundingBox: 'empty', position: p };
    },
    findBlock: () => null,
    findBlocks: () => [],
    clearControlStates: () => {},
    pathfinder: { setGoal: () => {}, setMovements: () => {} },
  };
  const sc = buildCompassScout(scoutBot, { radius: 64 });
  assert.match(sc.summary, /高坡\+10@44,74,0/);
  assert.match(sc.summary, /花@44,75,0/);
  let reads = 0;
  const terrain = buildCompassScout({
    ...scoutBot,
    entities: {
      1: { name: 'cow', id: 1, position: new Vec3(-30.4, 64, 0) },
      2: { name: 'horse', id: 2, position: new Vec3(-30.2, 64, 0) },
      3: { name: 'cat', id: 3, position: new Vec3(-20, 64, 0), isValid: false },
    },
    blockAt(p) {
      reads++;
      if (p.x > 0) return null;
      if ((p.z > 0 && p.y >= 66) || (p.x === -26 && p.z === 0)) return { name: 'stone', boundingBox: 'block' };
      if (p.y >= 70 && p.y <= 78) return { name: 'oak_leaves', boundingBox: 'block' };
      if (p.z === -20 && p.y === 63) return { name: 'water', boundingBox: 'empty' };
      if (p.z === 12 && p.y === 64) return { name: 'poppy', boundingBox: 'empty' };
      return p.y < 64 ? { name: 'dirt', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
    },
  }, { basePos: new Vec3(-1.1, 64, 0), radius: 64 });
  assert.match(terrain.summary, /水面\(20m@-2,63,-20\)/);
  assert.match(terrain.summary, /树林/);
  assert.match(terrain.summary, /东:未加载/);
  assert.match(terrain.summary, /花@-2,64,12/);
  assert.match(terrain.summary, /horse#2@-31,64,0/);
  assert.doesNotMatch(terrain.summary, /高坡|cow#|cat#/);
  assert.ok(reads < 1200, 'flat loaded columns should not scan the full vertical range');
  assert.ok(buildCompassScout({ ...scoutBot, blockAt: () => null }).directions.every(d => !d.loadedSamples));
  const partial = buildCompassScout({ ...scoutBot, blockAt: p => p.x > 50 ? null : scoutBot.blockAt(p) });
  assert.ok(partial.directions[2].tags.includes('部分未加载'));
  assert.ok(!sc.summary.includes('未加载'));
  assert.ok(sc.summary.includes('北:') && sc.summary.includes('水面'), `north river must appear in compass scout: ${sc.summary}`);
  assert.ok(sc.summary.includes('东:') && sc.summary.includes('flower_forest') && sc.summary.includes('horse#88@45,66,0'), `east flower_forest & horse must appear in compass scout: ${sc.summary}`);
  const scoutCode = await executeFreePlayCode(
    scoutBot,
    `const s = scout(64); log(s.summary);`,
    { placedSigns: new Map(), leashOrigin: new Vec3(0, 64, 0), leashRadius: 128, isInDanger: () => false }
  );
  assert.equal(scoutCode.ok, true);
  assert.equal(scoutCode.observedWorld, true, 'calling scout() in sandbox must count as active world observation');
  assert.ok(scoutCode.logs[0]?.includes('horse#88@45,66,0'));
  const scoutOp = await executeFreePlayOp(
    scoutBot,
    { op: 'scout', radius: 64 },
    { placedSigns: new Map(), leashOrigin: new Vec3(0, 64, 0), leashRadius: 128, isInDanger: () => false }
  );
  assert.equal(scoutOp.ok, true);
  assert.ok(scoutOp.note.includes('远景速览(64格)'));
  let capturedScoutPrefix = '';
  await runFreePlaySession(scoutBot, {
    goal: '去看看周边风景',
    durationMs: 30000,
    maxTurns: 1,
    minTurnGapMs: 1,
    requestTurn: async (payload, { parse }) => {
      capturedScoutPrefix = payload.userPrompt;
      return { parsed: parse(JSON.stringify({ thought: '看到远景', done: true, summary: 'ok' })) };
    },
  });
  assert.ok(capturedScoutPrefix.includes('# 远景速览(64格八方位):') && capturedScoutPrefix.includes('horse#88@45,66,0'), 'frozen sessionPrefix must include initial 64m compass scout');

  // 第 2 步规划失败，第 3 步最后一个动作触发防溺水。续接须保留已完成动作，丢弃未完成的收尾。
  const swim = fixture();
  const prompts = [];
  const recovered = await runFreePlaySession(swim.bot, {
    minTurnGapMs: 0, maxTurns: 4,
    isInDanger: swim.guard.isRescuing,
    bodyLanguage: { trigger: () => swim.tick(8) },
    onDangerDefend: async () => {
      swim.bot.entity.position.x = 160;
      swim.bot.entity.isInWater = false;
      swim.tick(16);
      return { water: true, defended: false };
    },
    requestTurn: async (payload, { parse }) => {
      prompts.push(payload);
      if (prompts.length === 2) throw new Error('timeout');
      const decision = prompts.length === 1
        ? { plan: '北岸', code: 'scout(16)', memory: '发现渡口', nextNote: '再来钓鱼', landmark: { name: '渡口', position: [-2, 64, 3] } }
        : prompts.length === 3
          ? { actions: [{ op: 'emote', name: 'happy' }], done: true, memory: '桥已完工', nextNote: '假成果' }
          : { done: true, summary: '换气后收尾' };
      return { backend: 'agy', conversationId: 'river', model: 'test', parsed: parse(JSON.stringify(decision)) };
    },
  });
  swim.guard.stop();
  assert.equal(recovered.reason, 'done');
  assert.equal(recovered.defenseCount, 1);
  assert.match(prompts[2].deltaPrompt, /T1:.*远景速览.*再来钓鱼[\s\S]*T2:.*规划失败/);
  assert.match(prompts[3].deltaPrompt, /emote: OK[\s\S]*防溺水换气[\s\S]*"origin":\[160,64,0\]/);
  assert.doesNotMatch(prompts[3].deltaPrompt, /清理威胁|defend 护卫|T1:|# 检索/);
  assert.equal(recovered.memory, '发现渡口');
  assert.equal(recovered.nextNote, '再来钓鱼');
  assert.deepEqual(recovered.landmark.position, new Vec3(-2, 64, 3));
  assert.equal(recovered.landmark.dimension, 'overworld');

  const now = Date.now;
  let clock = now();
  const phases = [];
  try {
    Date.now = () => clock;
    const timed = await runFreePlaySession(scoutBot, {
      minTurnGapMs: 0,
      requestTurn: async ({ deltaPrompt }) => {
        phases.push(deltaPrompt);
        clock += phases.length === 1 ? 380000 : 51000;
        return { plan: '找马群', actions: [{ op: 'look_blocks', query: 'grass_block' }] };
      },
    });
    assert.equal(timed.reason, 'time_up');
    assert.match(timed.nextNote, /0,64,0.*找马群.*grass_block/);
    assert.doesNotMatch(phases[0], /# 提示/);
    assert.match(phases[1], /先用 nextNote/);
    assert.match(phases[2], /收尾设 done:true/);
  } finally {
    Date.now = now;
  }

  return { ok: true, waterSafety: true, compassScout64m: true };
}

async function checkFreePlayConversation() {
  const live = '\n# 当前现场\n余38s 换气后在(-20,64,3)，准备收尾';
  const head = '系统\n# 目标: 造桥\n# 本次探索完整历程\n';
  assert.equal(fitAgyPromptForWin32(head + live), head + live);
  assert.equal(fitAgyPromptForWin32('abc'.repeat(10000)).length, 28000);
  for (const prefix of [head, '# 新增历程\n']) {
    const prompt = prefix + 'T1: ' + '"\\'.repeat(9500) + '\nT2: 东岸花林' + live;
    const fitted = fitAgyPromptForWin32(prompt);
    assert.ok(fitted.startsWith(prefix) && fitted.endsWith('T2: 东岸花林' + live));
    assert.ok(fitted.length + (fitted.match(/["\\]/g)?.length || 0) <= 28000);
    assert.ok(fitAgyPromptForWin32(prefix + '字'.repeat(35000) + '桥头' + live).endsWith('桥头' + live));
  }
  assert.equal(parseFreePlayTurnOutput('{"actions":[{"op":"wait"}],"done":'), null);
  assert.equal(parseFreePlayTurnOutput('{"actions":[{"op":"wait"}],}'), null);
  assert.equal(parseFreePlayTurnOutput('{"op":"wait"}').actions[0].op, 'wait');

  // Exercise the real CLI argv, decoder, timeout and fallback without starting agy.
  const { syncBuiltinESMExports } = await import('node:module');
  const { PassThrough } = await import('node:stream');
  const cp = require('node:child_process');
  const original = cp.spawn;
  const env = { PLANNER_BACKEND: 'agy', PLANNER_MODEL: 'test-a-low', FREE_PLAY_EFFORT: 'medium',
    AGY_FALLBACK_MODELS: 'off', BACKUP_API_ORDER: 'none', AGY_BIN: 'fixture-only' };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  const calls = [];
  const answer = (id, body, cached = 0) => ({
    conversation_id: id, model: 'display-name', response: JSON.stringify(body), usage: { cache_read_tokens: cached },
  });
  const replies = [
    answer('A', { plan: '沿河', nextNote: '西岸有花', thought: '第一处' }),
    { response: '{"actions":[{"op":"wait"}]' }, answer('A2', { thought: '第二处' }),
    answer(null, { thought: '第三处' }), answer('B', { thought: '第四处' }),
    'timeout', answer('B2', { done: true, summary: '橘子湾' }, 42),
    { status: 'ERROR', error: 'quota exceeded' }, 'timeout',
  ];
  try {
    Object.assign(process.env, env);
    cp.spawn = (cmd, argv) => {
      assert.equal(cmd, 'fixture-only');
      calls.push({ id: argv.includes('--conversation') ? argv[argv.indexOf('--conversation') + 1] : null,
        prompt: argv[argv.indexOf('-p') + 1], model: argv[argv.indexOf('--model') + 1] });
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
      const reply = replies.shift();
      if (reply !== 'timeout') queueMicrotask(() => {
        const bytes = Buffer.from(JSON.stringify(reply));
        const cut = bytes.indexOf('橘') + 1;
        child.stdout.write(bytes.subarray(0, cut));
        child.stdout.end(bytes.subarray(cut));
        child.emit('close', 0);
      });
      return child;
    };
    syncBuiltinESMExports();
    const bot = { entity: { position: new Vec3(0, 64, 0) } };
    let step = 0;
    const results = [];
    const sessionRes = await runFreePlaySession(bot, {
      maxTurns: 5, minTurnGapMs: 0,
      async requestTurn(payload, opts) {
        if (++step === 3) process.env.PLANNER_MODEL = 'test-b-low';
        const result = await requestFreePlayTurn(payload, { ...opts, timeoutMs: 400 });
        results.push(result);
        return result;
      },
    });
    assert.equal(sessionRes.summary, '橘子湾');
    assert.equal(results[0].cachedTokens, 0);
    assert.equal(results.at(-1).cachedTokens, 42);
    assert.equal(getPlannerTelemetry().cachedTokens, 42);
    assert.deepEqual(calls.map(c => c.id), [null, 'A', null, null, null, 'B', null]);
    assert.equal(calls[3].model, 'test-b-medium');
    assert.ok(calls[1].prompt.startsWith('# 新增历程') && calls[1].prompt.includes('西岸有花'));
    assert.ok(calls[5].prompt.includes('T4:') && !calls[5].prompt.includes('T3:'));
    for (const i of [2, 3, 4, 6]) {
      assert.ok(calls[i].prompt.startsWith(FREE_PLAY_SYSTEM_PROMPT));
      assert.match(calls[i].prompt, /T1:.*西岸有花/);
    }
    const payload = { systemPrompt: 'system', userPrompt: 'full', deltaPrompt: 'delta' };
    const opts = { parse: parseFreePlayTurnOutput, timeoutMs: 400, session: { conversationId: 'B2' } };
    await assert.rejects(requestFreePlayTurn(payload, opts), /quota/);
    const controller = new AbortController();
    const pending = requestFreePlayTurn(payload, { ...opts, session: { conversationId: 'B3' }, signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.deepEqual(calls.slice(7).map(c => c.id), ['B2', 'B3'], 'no full replay on quota or stop');
  } finally {
    cp.spawn = original;
    syncBuiltinESMExports();
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  return { delta: true, modelChange: true, fullRetry: true, win32: true };
}

async function checkFreePlayRiverTrip() {
  const world = new Map();
  const placements = [], walks = [], turns = [], packets = [], signs = [], books = [];
  const client = new EventEmitter();
  const serializer = require('minecraft-protocol').createSerializer({ state: 'play', version: '1.21.11' });
  client.write = (name, params) => {
    serializer.createPacketBuffer({ name, params });
    packets.push({ name, ...params });
  };
  const horse = { id: 3, name: 'horse', position: new Vec3(1, 64, 0) };
  const bot = Object.assign(new EventEmitter(), {
    _client: client, registry: minecraftData('1.21.11'), version: '1.21.11',
    entity: { id: 1, position: new Vec3(0.5, 64, 0.5) }, entities: { 3: horse },
    inventory: { items: () => ['oak_boat', 'oak_planks', 'oak_stairs', 'oak_sign', 'writable_book']
      .map((name, i) => ({ name, count: 8, slot: 36 + i })) },
    blockAt(p) {
      const name = world.get(p.toString()) ?? (p.y <= 63 ? (p.x <= 0 ? 'grass_block' : 'water') : 'air');
      return { name, position: p, getSignText: () => [signs.at(-1) ?? '', ''], boundingBox: ['air', 'water'].includes(name) ? 'empty' : 'block' };
    },
    pathfinder: {
      setGoal() {}, setMovements() {},
      async goto({ x, y, z }) {
        walks.push([x,y,z]);
        bot.entity.position.set(x + 0.5, y, z + 0.5);
      },
    },
    async equip(it) { bot.heldItem = it; }, async unequip() { bot.heldItem = null; },
    async lookAt(p) { turns.push(p); },
    async placeBlock(ref, face, opts) {
      placements.push({ ref: ref.name, face, opts });
      world.set(ref.position.plus(face).toString(), bot.heldItem.name);
    },
    updateSign(b, text) { signs.push(text); },
    async signBook(slot, pages) { books.push(pages); },
    activateItem() { bot.entities[7] = { id: 7, name: 'oak_boat', position: new Vec3(2.5, 63.8, 0.5) }; },
    mount(e) { bot.vehicle = e; e.passengers = [bot.entity]; },
    moveVehicle(left, forward) { client.write('player_input', { inputs: { forward: Boolean(forward) } }); },
    setControlState(key, val) {
      if (key === 'sneak' && val && bot.vehicle) client.emit('set_passengers', { entityId: bot.vehicle.id, passengers: [] });
    },
  });
  bot._placeBlockWithOptions = bot.placeBlock;
  const state = { placedBlocks: new Map(), placedSigns: new Map(), leashOrigin: new Vec3(0,64,0), leashRadius: 128 };
  const op = action => executeFreePlayOp(bot, action, state);
  assert.equal((await op({ op: 'put', item: 'oak_boat', x: -1, y: 64, z: 0 })).ok, false);
  const prompts = [];
  const trip = await runFreePlaySession(bot, {
    maxTurns: 3, minTurnGapMs: 0,
    async requestTurn(payload) {
      prompts.push(payload);
      if (prompts.length === 1) return { code: 'await useEntity(3); await dismount(); const b = await put("oak_boat",2,64,0); await useEntity(b.id);' };
      if (prompts.length === 2) return { code: 'await swim(6,0,3)' };
      return { done: true };
    },
  });
  assert.equal(trip.reason, 'done');
  assert.match(prompts[1].deltaPrompt, /已乘上 horse#3.*已下船或下坐骑.*船已下水.*已乘上 oak_boat#7/);
  assert.match(prompts[1].deltaPrompt, /"mounted":"oak_boat#7"/);
  assert.match(prompts[2].deltaPrompt, /已划船至/);
  assert.equal(bot.vehicle, null);
  assert.equal(client.listenerCount('set_passengers'), 0);
  const steps = packets.filter(p => p.name === 'vehicle_move');
  assert.ok(steps.length > 3 && steps.every((p, i) => p.yaw === -90 && p.x > (steps[i-1]?.x ?? 2.5) && p.z === 0.5));
  assert.equal(steps.at(-1).x, bot.entity.position.x);
  assert.deepEqual(packets.filter(p => p.name === 'steer_boat').map(p => p.leftPaddle && p.rightPaddle), [true, false]);
  bot.mount(bot.entities[7]);
  const row = () => op({ op: 'swim', x: 12, z: 0, sec: 2 });
  const correction = { x: 3.5, y: 63.8, z: 0.5 };
  setTimeout(() => client.emit('vehicle_move', correction), 10);
  assert.equal((await row()).ok, false);
  assert.equal(bot.entity.position.x, correction.x);
  assert.equal(client.listenerCount('vehicle_move'), 0);
  world.set(new Vec3(4, 64, 0).toString(), 'stone');
  const beforeObstacle = packets.filter(p => p.name === 'vehicle_move').length;
  assert.equal((await row()).ok, false);
  assert.ok(packets.filter(p => p.name === 'vehicle_move').slice(beforeObstacle).every(p => p.x < 4));
  world.clear();
  bot.vehicle.passengers.unshift(horse);
  const packetCount = packets.length;
  assert.equal((await row()).ok, false);
  assert.equal(packets.length, packetCount);
  bot.vehicle = null;
  bot.entity.position.set(0.5, 64, 0.5);

  const put = (x, opts) => op({ op: 'put', item: 'oak_planks', x, y: 64, z: 1, ...opts });
  assert.equal((await put(3)).ok, false, 'no floating bridge');
  for (let i = 0; i <= 5; i++) assert.equal((await put(i, i === 5 ? { face: 'east' } : {})).ok, true, 'bridge plank ' + i);
  assert.deepEqual(walks, [[4,65,1]], 'advance along bridge only when necessary');
  assert.ok(placements.slice(1).every(p => p.ref === 'oak_planks' && p.face.x === 1));
  assert.equal((await put(5, { item: 'oak_stairs', y: 65, lookAt: [5, 63, -7] })).ok, true);
  assert.ok(turns.at(-1).z > bot.entity.position.z && turns.at(-1).x === bot.entity.position.x);
  assert.equal(placements.at(-1).opts.forceLook, 'ignore');
  assert.ok((await op({ op: 'write_sign', face: 'north', x: 5, y: 64, z: 0, lines: ['桥头', '橘子湾'] })).ok);
  assert.equal(placements.at(-1).face.z, -1);
  assert.deepEqual(signs, ['桥头\n橘子湾']);
  const edit = lines => op({ op: 'write_sign', x: 5, y: 64, z: 0, lines });
  assert.ok((await edit(['桥头', '橘子湾', '', ''])).ok);
  assert.equal(signs.length, 1, 'same text should not reopen the editor');
  let front = false;
  bot.activateBlock = async block => {
    client.emit('open_sign_entity', { location: block.position.offset(1, 0, 0), isFrontText: true });
    client.emit('open_sign_entity', { location: block.position, isFrontText: front });
  };
  const held = bot.heldItem;
  bot.inventory.firstEmptyInventorySlot = () => null;
  assert.equal((await edit(['满包'])).ok, false);
  assert.equal(bot.heldItem, held, 'never unequip with a full inventory');
  bot.inventory.firstEmptyInventorySlot = () => 44;
  assert.equal((await edit(['背面'])).ok, false);
  assert.equal(signs.length, 1);
  front = true;
  assert.ok((await edit(['桥头', '', '渡口'])).ok);
  assert.equal(signs.at(-1), '桥头\n\n渡口');
  const controller = new AbortController();
  state.signal = controller.signal;
  const activate = bot.activateBlock;
  bot.activateBlock = async () => controller.abort();
  await assert.rejects(edit(['取消']), { name: 'AbortError' });
  assert.equal(client.listenerCount('open_sign_entity'), 0);
  state.signal = undefined;
  bot.activateBlock = activate;
  let writes = 0;
  bot.updateSign = () => { writes++; }; // Paper 丢弃请求，无方块实体更新。
  assert.match((await edit(['未确认'])).note, /未确认/);
  signs.push('主人刚改了字');
  assert.equal((await edit(['不要覆盖'])).ok, false);
  assert.equal(writes, 1);
  assert.equal(client.listenerCount('open_sign_entity'), 0);

  const pages = ['第一天\n桥头', '花'.repeat(270), ...Array(12).fill('河边')];
  assert.equal((await op({ op: 'write_book', pages })).pageCount, 12);
  assert.deepEqual(books[0].slice(0, 2), ['第一天\n桥头', '花'.repeat(256)]);
  assert.equal((await op({ op: 'write_book', pages: [''] })).ok, false);
  assert.equal(books.length, 1);
  return { boatPackets: true, dismount: true, bridge: true, chair: true, sign: true, book: true };
}

async function checkFreePlayFieldFeedback() {
  const empty = { data: { value: 0 } };
  const flower = { name: 'cornflower', count: 1 };
  const pos = new Vec3(0, 64, 0);
  const cat = { id: 12, uuid: '1234abcd-0000-4444-aaaa-000000000000', name: 'cat', metadata: { 17: 5 }, position: pos };
  const bot = {
    entity: { position: pos }, game: { minY: -64, height: 384 },
    registry: {
      blocksByStateId: [{ id: 0 }, { id: 1 }, { id: 2 }],
      blocksByName: { oak_door: { id: 1, name: 'oak_door' }, birch_sign: { id: 2, name: 'birch_sign' } },
    },
    // 在 16 格 POI、64 格 find 边界各放一个单值区段；其余全空气。
    world: { getColumn(x, z) {
      const value = z === 0 && (x === 1 || x === 4) ? (x === 1 ? 1 : 2) : 0;
      return { sections: { 8: value ? { data: { value } } : empty } };
    } },
    findBlocks: () => assert.fail('unexpected native scan'),
    findBlock: () => assert.fail('unexpected native scan'),
    blockAt(p) {
      const name = p.x === 64 ? 'birch_sign' : p.x === 16 ? 'oak_door' : 'air';
      return { name, position: p, boundingBox: 'empty', getSignText: () => ['渡口候船处\n\n免票\n', '沿花路回家。\n\n\n'] };
    },
    entities: {
      cat, sheep: { id: 13, name: 'sheep', metadata: { 17: 4 }, position: pos },
      horse: { id: 14, name: 'horse', metadata: { 17: 2 }, position: pos },
      item: { id: 15, name: 'item', position: pos, getDroppedItem() { throw Error('metadata pending'); } },
    },
    inventory: { items: () => [flower] },
  };
  const obs = buildFreePlayObservation(bot);
  assert.deepEqual(obs.poi, ['door@16,64,0']);
  assert.match(obs.see.join(' '), /cat#12\[驯\]\[坐\].*sheep#13@.*horse#14\[驯\].*drop:item/);
  const run = async code => {
    const result = await executeFreePlayCode(bot, code, {});
    assert.ok(result.ok, result.error);
    return result.logs.map(line => JSON.parse(line));
  };
  const [short, signs, board, air] = await run("log(find('sign',63));log(find('sign',64));log(at(64,64,0));log(at(0,64,0))");
  assert.deepEqual(short, []);
  assert.deepEqual(signs, [{ name: 'birch_sign', x: 64, y: 64, z: 0, dist: 64 }]);
  assert.deepEqual([board.front, board.back, air.front], ['渡口候船处\n\n免票', '沿花路回家。', undefined]);
  const look = await executeFreePlayOp(bot, { op: 'look_blocks', query: 'sign', radius: 64 }, {});
  assert.match(look.note, /birch_sign@64,64,0/);

  cat.id = 77;
  cat.metadata[17] = 4;
  bot.entities.item.getDroppedItem = () => ({ name: 'cornflower', count: 3 });
  const [[pet], [stack]] = await run("log(mobs('cat'));log(mobs('item'))");
  assert.deepEqual([pet.petKey, pet.id, pet.sitting], ['1234abcd', 77, undefined]);
  assert.deepEqual([stack.item, stack.count], ['cornflower', 3]);
  const collecting = executeFreePlayOp(bot, { op: 'collect' }, {});
  delete bot.entities.item;
  flower.count += 3;
  const result = await collecting;
  assert.ok(result.ok);
  assert.deepEqual(result.items, [{ name: 'cornflower', count: 3 }]);
  const again = await executeFreePlayOp(bot, { op: 'collect' }, {});
  assert.ok(!again.ok && !again.items.length);
  return { poiAndFind: true, signFaces: true, pets: true, pickup: true };
}

async function checkFreePlaySuite(checks) {
  checks.freePlayConversation = await checkFreePlayConversation();
  checks.freePlayRiverTrip = await checkFreePlayRiverTrip();
  checks.freePlayFieldFeedback = await checkFreePlayFieldFeedback();
  checks.issue167FreePlayChannel = await checkIssue167FreePlayChannel();
  checks.safeCraftAndMixedVariants = await checkSafeCraftAndMixedVariants();
  checks.freePlayDoorOpScanAndWarehouseLv2 = await checkFreePlayDoorOpScanAndWarehouseLv2();
  checks.issue176FreePlayUpgradeAndChestMemory = await checkIssue176FreePlayUpgradeAndChestMemory();
  checks.issue178FreePlay8MinAndWeights = await checkIssue178FreePlay8MinAndWeights();
  checks.issue180WaterSafety = await checkIssue180WaterSafety();
}

async function main() {
  const report = { ok: true, isolated: true, dataDir, checks: {} };
  async function runChecks() {
    if (args['free-play-only']) return checkFreePlaySuite(report.checks);
    report.checks.syntax = checkSyntaxAll();
    report.checks.issue109 = await checkIssue109();
    report.checks.issue111 = await checkIssue111();
    report.checks.aud21 = await checkRuntimeIsolation();
    report.checks.aud22 = await checkBotLifecycle();
    report.checks.windowsLaunchers = checkWindowsLaunchers();
    report.checks.issue71 = await checkConstructionSafety();
    report.checks.blueprintsAndRotation = await checkBlueprintsAndRotation();
    report.checks.pantheonLoneBuilding = checkPantheonLoneBuilding();
    report.checks.issue154FarmlandFollowProactive = await checkIssue154FarmlandFollowAndProactive();
    report.checks.issue156CombatTorchAndCraft = await checkIssue156CombatTorchAndCraft();
    await checkFreePlaySuite(report.checks);
    report.checks.builderAuthorityAndPersistence = await checkBuilderAuthorityAndPersistence();
    report.checks.dailyPlay = await checkDailyPlay();
    report.checks.swordFollow = checkSwordFollow();
    report.checks.issue164Exploration = await checkIssue164Exploration();
    report.checks.nearbySupply = await checkNearbySupply();
    report.checks.rationRequests = await checkRationRequests();
    report.checks.warehousePriority = await checkWarehousePriority();
    report.checks.issue104Chores = await checkIssue104Chores();
    report.checks.jars = assetsRoot ? checkRequiredJars() : { skipped: true };
    report.checks.clientAssetsAndShaders = assetsRoot ? checkClientAssetsAndShaders() : { skipped: true };
    report.checks.opKitManager = await checkOpKitManager();
    report.checks.structuredMemory = checkStructuredMemory();
    report.checks.voiceEchoFilter = checkVoiceEchoFilter();
    report.checks.voiceDefaults = checkVoiceDefaults();
    report.checks.hazardCooldown = checkHazardCooldown();
    report.checks.cavePartnerAndTactics = await checkCavePartnerAndTactics();
    report.checks.issue100 = await checkIssue100Combat();
    report.checks.digTime121Patch = check121DigTimePatch();
    report.checks.choresNullSafety = await checkChoresNullSafety();
    report.checks.mineAndFishEndToEnd = await checkMineAndFishEndToEnd();
    report.checks.coreSkillOptimizations = checkCoreSkillOptimizations();
    report.checks.netherAndElytraSystems = await checkNetherAndElytraSystems();
    report.checks.restCycleAndStability = checkRestCycleAndStability();
    report.checks.emoteAndCpmAssets = checkEmoteAndCpmAssets();
    report.checks.categorizedChestsAndGear = await checkCategorizedChestsAndGear();
    report.checks.continuousWork = await checkContinuousWork();
    report.checks.foodOfferInteraction = await checkFoodOfferInteraction();
    report.checks.coopMealsAndOutfits = await checkCoopMealsAndOutfits();
    report.checks.panelSmoke = await checkPanelSmoke();
    report.checks.moriVoice = checkMoriVoice();
    report.checks.giftTeleportAndBack = await checkGiftTeleportAndBack();
    report.checks.pluggableTts = await checkPluggableTtsProvider();
    report.checks.backupApiProviders = await checkBackupApiProviders();
    report.checks.issues77_72_73_75 = await checkIssues77_72_73_75();
    if (runLiveMimo) {
      report.checks.liveMiMo = await checkLiveMiMoRoundTrip();
    } else {
      report.checks.liveMiMo = { skipped: true };
    }
  }
  try {
    await runChecks();
  } catch (err) {
    report.ok = false;
    report.error = err?.stack || err?.message || String(err);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 3 });
    report.tempRemoved = !fs.existsSync(tempRoot);
  }
  console[report.ok ? 'log' : 'error'](JSON.stringify(report, null, 2));
  process.exit(report.ok ? 0 : 1);
}

await main();
