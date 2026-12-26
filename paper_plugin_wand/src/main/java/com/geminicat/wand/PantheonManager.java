package com.geminicat.wand;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Deque;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.zip.GZIPInputStream;
import net.kyori.adventure.text.Component;
import org.bukkit.Bukkit;
import org.bukkit.Chunk;
import org.bukkit.HeightMap;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Sound;
import org.bukkit.Tag;
import org.bukkit.World;
import org.bukkit.block.Biome;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.Container;
import org.bukkit.block.Sign;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.data.Waterlogged;
import org.bukkit.block.sign.Side;
import org.bukkit.block.sign.SignSide;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Item;
import org.bukkit.entity.Monster;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.world.ChunkLoadEvent;
import org.bukkit.generator.structure.GeneratedStructure;
import org.bukkit.generator.structure.Structure;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.BookMeta;
import org.bukkit.scheduler.BukkitTask;
import org.bukkit.util.BoundingBox;

/**
 * Faithful Millénaire 9.x Panthéon (万神殿) natural world-generation manager.
 *
 * <p>Reproduces Millénaire's lone-building generation pipeline from
 * {@code norman/villages/pantheon.json}, {@code buildings/lone/pantheon.json},
 * {@code VillageSpawnQueue}, {@code SiteValidator}, {@code StructureAvoidance},
 * {@code TerrainPreparer}, {@code PanelPlacer}, and {@code VillageNotifier}:
 * <ul>
 *   <li>Overworld new chunks only ({@code ChunkLoadEvent#isNewChunk}) — never touches explored chunks.</li>
 *   <li>Strictly beyond {@code minDistanceFromSpawn = 2000} blocks from world spawn.</li>
 *   <li>Open flat biomes ({@code #c:is_plains}, {@code #c:is_savanna}, {@code #c:is_snowy_plains}, {@code #c:is_desert})
 *       with {@code >= 60%} biome validity across {@code radius = 120}.</li>
 *   <li>{@code SiteValidator(radius=120, loneBuilding=true)} flatness check & vanilla structure avoidance.</li>
 *   <li>At most 1 Panthéon per world ({@code max = 1}), persisted in {@code pantheon.json}.</li>
 *   <li>Tick-sliced terrain flattening + placement (~2s total, zero lag) with 104 Chinese Hall of Fame signs.</li>
 *   <li>Zero region protection — intended as a freely harvestable hidden bonus monument.</li>
 * </ul>
 */
final class PantheonManager implements Listener {

    private static final String RESOURCE_PATH = "norman_pantheon.json.gz";
    private static final int DEFAULT_WIDTH = 93;
    private static final int DEFAULT_HEIGHT = 89;
    private static final int DEFAULT_DEPTH = 128;
    private static final int DEFAULT_GROUND_LEVEL = -1;
    private static final int DEFAULT_AREA_TO_CLEAR = 6;
    private static final int DEFAULT_RADIUS = 120;
    private static final int DEFAULT_MIN_DISTANCE_FROM_SPAWN = 2000;
    private static final float DEFAULT_MIN_BIOME_VALIDITY = 0.60f;
    private static final int NOTIFICATION_RADIUS = 2000;
    private static final int DISCOVERY_RADIUS = 96;

    // Millénaire VillageSpawnQueue constants
    private static final int MAX_LB_CHECKED_PER_TICK = 24;
    private static final int MAX_EXPENSIVE_PER_TICK = 3;
    private static final int MAX_LB_QUEUE_SIZE = 2000;
    private static final int MAX_RESOLVED_CHUNKS = 65536;
    private static final long LB_TTL_TICKS = 72000L;
    private static final long LB_RETRY_BACKOFF_TICKS = 20L;

    // Millénaire SiteValidator constants calibrated for the Panthéon's 93x128 footprint in MC 1.21 terrain
    // (1.21 Caves & Cliffs terrain has more rolling hills/rivers than 1.12; validate the actual monument footprint + 16-block buffer)
    private static final int SITE_MAX_HEIGHT_VARIANCE = 12;
    private static final int SITE_SEA_LEVEL = 62;
    private static final int SITE_MAX_LAVA_BLOCKS = 4;
    private static final float SITE_MIN_QUOTA = 0.85f;
    private static final float SITE_MAX_WATER_RATIO = 0.12f;
    private static final float SITE_MAX_SLOPE_RATIO = 0.08f;
    private static final int SITE_SAMPLE_STEP = 8;
    private static final int SITE_HALF_W = DEFAULT_WIDTH / 2 + DEFAULT_AREA_TO_CLEAR + 12;   // 64
    private static final int SITE_HALF_D = DEFAULT_DEPTH / 2 + DEFAULT_AREA_TO_CLEAR + 10;   // 80

    // Millénaire TerrainPreparer constants
    private static final int FOUNDATION_DEPTH = 10;
    private static final int CLEAR_ABOVE_MARGIN = 24;

    // Tick-slicing budgets (smooth ~2s total generation without TPS spikes)
    private static final int SURFACE_SCAN_COLUMNS_PER_TICK = 5000;
    private static final int TERRAIN_COLUMNS_PER_TICK = 1200;
    private static final int SOLID_BLOCKS_PER_TICK = 3000;

    // Millénaire 9.0.3 norman/villages/pantheon.json biome_tags:
    // #c:is_plains, #c:is_savanna, #c:is_snowy_plains, #c:is_desert
    private static final Set<String> ALLOWED_BIOMES = Set.of(
            "plains",
            "sunflower_plains",
            "savanna",
            "savanna_plateau",
            "snowy_plains",
            "ice_spikes",
            "desert"
    );

    // Millénaire StructureAvoidance keys
    private static final Set<String> AVOIDED_STRUCTURES = Set.of(
            "pillager_outpost",
            "desert_pyramid",
            "jungle_pyramid",
            "swamp_hut",
            "mansion",
            "igloo"
    );

    private static final Set<Material> PRESERVED_FOUNDATION_MATERIALS = Set.of(
            Material.STONE,
            Material.GRANITE,
            Material.DIORITE,
            Material.ANDESITE,
            Material.DIRT,
            Material.COARSE_DIRT,
            Material.GRAVEL,
            Material.SAND,
            Material.RED_SAND,
            Material.SANDSTONE,
            Material.RED_SANDSTONE,
            Material.CLAY,
            Material.DEEPSLATE,
            Material.GRASS_BLOCK,
            Material.PODZOL,
            Material.MYCELIUM
    );

    private static final String[] DIRECTIONS_ZH = {
            "正北", "东北", "正东", "东南", "正南", "西南", "正西", "西北"
    };

    private final GeminiVillageWandPlugin plugin;
    private final Gson gson;
    private final File stateFile;

    // Persistent state
    private volatile boolean enabled = true;
    private volatile boolean spawned = false;
    private volatile String spawnedWorld = "world";
    private volatile int centerX = 0;
    private volatile int baseY = 0;
    private volatile int centerZ = 0;
    private volatile int originX = 0;
    private volatile int originY = 0;
    private volatile int originZ = 0;
    private volatile String spawnedBiome = "";
    private volatile long spawnedAtMs = 0L;
    private volatile int minDistanceFromSpawn = DEFAULT_MIN_DISTANCE_FROM_SPAWN;
    private volatile int validationRadius = DEFAULT_RADIUS;
    private final Set<String> discoveredBy = new LinkedHashSet<>();

    // Pending resume info if server stopped mid-placement
    private volatile boolean pendingPlacement = false;
    private volatile String pendingWorld = "";
    private volatile int pendingCenterX = 0;
    private volatile int pendingCenterZ = 0;
    private volatile String pendingBiome = "";

    // Runtime queues & tasks
    private final Deque<LBCandidate> loneBuildingQueue = new ArrayDeque<>();
    private final Set<Long> queuedCoarseCells = new HashSet<>();
    private final Set<Long> resolvedChunks = new HashSet<>();
    private long statEnqueued = 0L;
    private long statDeferredCoverage = 0L;
    private long statRejBiome = 0L;
    private long statRejStructure = 0L;
    private long statRejTerrain = 0L;
    private float statBestQuota = 0.0f;
    private String statBestReason = "";
    private BukkitTask spawnQueueTask;
    private BukkitTask discoveryTask;
    private PlacementJob activeJob;

    PantheonManager(GeminiVillageWandPlugin plugin, Gson gson) {
        this.plugin = plugin;
        this.gson = gson;
        this.stateFile = new File(plugin.getDataFolder(), "pantheon.json");
    }

    void enable() {
        loadState();
        Bukkit.getPluginManager().registerEvents(this, plugin);
        this.spawnQueueTask = Bukkit.getScheduler().runTaskTimer(plugin, this::tickSpawnQueue, 40L, 5L);
        this.discoveryTask = Bukkit.getScheduler().runTaskTimer(plugin, this::tickDiscovery, 80L, 40L);
        if (pendingPlacement && !spawned && pendingWorld != null && !pendingWorld.isBlank()) {
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                World w = Bukkit.getWorld(pendingWorld);
                if (w != null && !spawned && activeJob == null) {
                    plugin.getLogger().info("[Pantheon] Resuming interrupted Panthéon placement at ("
                            + pendingCenterX + ", " + pendingCenterZ + ") in " + w.getName());
                    startPlacement(w, pendingCenterX, pendingCenterZ, pendingBiome, null);
                }
            }, 60L);
        }
        plugin.getLogger().info("[Pantheon] Enabled (enabled=" + enabled
                + ", spawned=" + spawned
                + (spawned ? ", pos=" + spawnedWorld + "(" + centerX + "," + baseY + "," + centerZ + ")" : "")
                + ", minDist=" + minDistanceFromSpawn + ", radius=" + validationRadius + ").");
    }

    void disable() {
        if (spawnQueueTask != null) {
            spawnQueueTask.cancel();
            spawnQueueTask = null;
        }
        if (discoveryTask != null) {
            discoveryTask.cancel();
            discoveryTask = null;
        }
        if (activeJob != null) {
            activeJob.abortAndReleaseTickets();
            activeJob = null;
        }
        loneBuildingQueue.clear();
        queuedCoarseCells.clear();
        resolvedChunks.clear();
        saveState(true);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onChunkLoad(ChunkLoadEvent event) {
        if (!enabled || spawned || activeJob != null) {
            return;
        }
        World world = event.getWorld();
        if (world.getEnvironment() != World.Environment.NORMAL) {
            return;
        }
        Chunk chunk = event.getChunk();
        if (resolvedChunks.size() < MAX_RESOLVED_CHUNKS) {
            resolvedChunks.add(chunk.getChunkKey());
        }
        if (!event.isNewChunk()) {
            return;
        }
        int cx = chunk.getX();
        int cz = chunk.getZ();
        int candX = (cx << 4) + 8;
        int candZ = (cz << 4) + 8;

        Location spawn = world.getSpawnLocation();
        long dx = candX - spawn.getBlockX();
        long dz = candZ - spawn.getBlockZ();
        long distSq = dx * dx + dz * dz;
        long minDist = Math.max(0, minDistanceFromSpawn);
        if (distSq <= minDist * minDist) {
            return;
        }

        // Coarse 2x2 chunk dedupe so dense plains exploration doesn't flood the queue
        long coarseKey = packCell(cx >> 1, cz >> 1);
        if (queuedCoarseCells.contains(coarseKey) || loneBuildingQueue.size() >= MAX_LB_QUEUE_SIZE) {
            return;
        }

        int surfaceY = world.getHighestBlockYAt(candX, candZ, HeightMap.MOTION_BLOCKING_NO_LEAVES);
        if (surfaceY <= world.getMinHeight()) {
            return;
        }
        String biomeKey = biomeKeyOf(world.getBiome(candX, surfaceY, candZ));
        if (!ALLOWED_BIOMES.contains(biomeKey)) {
            return;
        }

        queuedCoarseCells.add(coarseKey);
        statEnqueued++;
        loneBuildingQueue.addLast(new LBCandidate(
                world.getName(), candX, candZ, coarseKey, distSq, world.getFullTime(), 0L));
    }

    private void tickSpawnQueue() {
        if (!enabled || spawned || activeJob != null || loneBuildingQueue.isEmpty()) {
            return;
        }
        int scanBudget = Math.min(loneBuildingQueue.size(), 64);
        int expensiveUsed = 0;

        for (int i = 0; i < scanBudget; i++) {
            // Check newest candidates first (LIFO) so the player's currently loaded area is never starved by old chunks
            LBCandidate cand = loneBuildingQueue.pollLast();
            if (cand == null) {
                return;
            }
            World world = Bukkit.getWorld(cand.worldName);
            if (world == null || world.getEnvironment() != World.Environment.NORMAL) {
                queuedCoarseCells.remove(cand.coarseKey);
                continue;
            }
            long nowTick = world.getFullTime();
            if (nowTick - cand.enqueuedTick > LB_TTL_TICKS) {
                queuedCoarseCells.remove(cand.coarseKey);
                continue;
            }
            // If the player already left and the candidate's own chunk unloaded, drop stale candidate cleanly
            if (!world.isChunkLoaded(cand.x >> 4, cand.z >> 4)) {
                queuedCoarseCells.remove(cand.coarseKey);
                continue;
            }
            if (nowTick < cand.retryAfterTick) {
                loneBuildingQueue.addFirst(cand);
                continue;
            }

            int coverageChunks = computeCoverageRadiusChunks(world);
            if (!isCoverageLoaded(world, cand.x, cand.z, coverageChunks)) {
                statDeferredCoverage++;
                loneBuildingQueue.addFirst(new LBCandidate(
                        cand.worldName, cand.x, cand.z, cand.coarseKey, cand.distToSpawnSq,
                        cand.enqueuedTick, nowTick + LB_RETRY_BACKOFF_TICKS));
                continue;
            }

            // Perform full Millénaire validation (bounded expensive checks per 5 ticks)
            expensiveUsed++;
            queuedCoarseCells.remove(cand.coarseKey);

            int surfaceY = world.getHighestBlockYAt(cand.x, cand.z, HeightMap.MOTION_BLOCKING_NO_LEAVES);
            if (surfaceY <= world.getMinHeight()) {
                if (expensiveUsed >= MAX_EXPENSIVE_PER_TICK) return;
                continue;
            }
            String centerBiome = biomeKeyOf(world.getBiome(cand.x, surfaceY, cand.z));
            if (!ALLOWED_BIOMES.contains(centerBiome)) {
                statRejBiome++;
                if (expensiveUsed >= MAX_EXPENSIVE_PER_TICK) return;
                continue;
            }
            if (!checkBiomeValidity(world, cand.x, surfaceY, cand.z, validationRadius)) {
                statRejBiome++;
                if (expensiveUsed >= MAX_EXPENSIVE_PER_TICK) return;
                continue;
            }
            if (hasStructureOrProtectionConflict(world, cand.x, cand.z, validationRadius)) {
                statRejStructure++;
                if (expensiveUsed >= MAX_EXPENSIVE_PER_TICK) return;
                continue;
            }
            if (!validateSiteTerrain(world, cand.x, cand.z, validationRadius)) {
                statRejTerrain++;
                if (expensiveUsed >= MAX_EXPENSIVE_PER_TICK) return;
                continue;
            }

            plugin.getLogger().info("[Pantheon] Natural Millénaire spawn validated at "
                    + world.getName() + "(" + cand.x + "," + surfaceY + "," + cand.z
                    + "), distFromSpawn=" + Math.round(Math.sqrt(cand.distToSpawnSq))
                    + ", biome=" + centerBiome);
            startPlacement(world, cand.x, cand.z, centerBiome, null);
            return;
        }
    }

    private int computeCoverageRadiusChunks(World world) {
        int vd = Math.max(4, world.getViewDistance());
        return Math.min(8, Math.max(5, vd - 1));
    }

    private boolean isCoverageLoaded(World world, int centerX, int centerZ, int radiusChunks) {
        int ccx = centerX >> 4;
        int ccz = centerZ >> 4;
        for (int cx = ccx - radiusChunks; cx <= ccx + radiusChunks; cx++) {
            for (int cz = ccz - radiusChunks; cz <= ccz + radiusChunks; cz++) {
                if (!world.isChunkLoaded(cx, cz)) {
                    return false;
                }
            }
        }
        return true;
    }

    private boolean checkBiomeValidity(World world, int cx, int sampleY, int cz, int radius) {
        int validCount = 0;
        int totalCount = 0;
        for (int gx = -radius; gx <= radius; gx += 16) {
            for (int gz = -radius; gz <= radius; gz += 16) {
                totalCount++;
                String b = biomeKeyOf(world.getBiome(cx + gx, sampleY, cz + gz));
                if (ALLOWED_BIOMES.contains(b)) {
                    validCount++;
                }
            }
        }
        if (totalCount == 0) {
            return false;
        }
        return ((float) validCount / totalCount) >= DEFAULT_MIN_BIOME_VALIDITY;
    }

    private boolean hasStructureOrProtectionConflict(World world, int cx, int cz, int radius) {
        int scanRadius = radius + 3;
        int minChunkX = (cx - scanRadius) >> 4;
        int maxChunkX = (cx + scanRadius) >> 4;
        int minChunkZ = (cz - scanRadius) >> 4;
        int maxChunkZ = (cz + scanRadius) >> 4;

        for (int chX = minChunkX; chX <= maxChunkX; chX++) {
            for (int chZ = minChunkZ; chZ <= maxChunkZ; chZ++) {
                if (!world.isChunkLoaded(chX, chZ)) {
                    continue;
                }
                Chunk chunk = world.getChunkAt(chX, chZ);
                Collection<GeneratedStructure> structures = chunk.getStructures();
                if (structures == null || structures.isEmpty()) {
                    continue;
                }
                for (GeneratedStructure gs : structures) {
                    if (gs == null) continue;
                    Structure st = gs.getStructure();
                    if (st == null || st.getKey() == null) continue;
                    String key = st.getKey().getKey().toLowerCase(Locale.ROOT);
                    if (key.startsWith("village") || AVOIDED_STRUCTURES.contains(key)) {
                        return true;
                    }
                }
            }
        }

        int halfW = DEFAULT_WIDTH / 2 + DEFAULT_AREA_TO_CLEAR + 4;
        int halfD = DEFAULT_DEPTH / 2 + DEFAULT_AREA_TO_CLEAR + 4;
        return plugin.intersectsAnyProtectedRegion(
                world.getName(),
                cx - halfW, world.getMinHeight(), cz - halfD,
                cx + halfW, world.getMaxHeight(), cz + halfD);
    }

    /**
     * Port of Millénaire's {@code SiteValidator} focused on the Panthéon's actual 93x128 footprint + margin
     * (so distant rivers outside the building do not cause 0% spawn rate in MC 1.21 terrain, while oceans,
     * lakes, cliffs, ravines, and lava pools over the monument site are still strictly rejected).
     */
    private boolean validateSiteTerrain(World world, int cx, int cz, int radius) {
        int nmsCenterY = world.getHighestBlockYAt(cx, cz, HeightMap.MOTION_BLOCKING_NO_LEAVES) + 1;
        if (nmsCenterY < SITE_SEA_LEVEL) {
            return false;
        }
        int yMax = nmsCenterY + SITE_MAX_HEIGHT_VARIANCE;
        int yMin = Math.max(nmsCenterY - SITE_MAX_HEIGHT_VARIANCE, SITE_SEA_LEVEL);

        int halfW = Math.min(radius, SITE_HALF_W);
        int halfD = Math.min(radius, SITE_HALF_D);
        int xMin = cx - halfW;
        int xMax = cx + halfW;
        int zMin = cz - halfD;
        int zMax = cz + halfD;

        float numGood = 0.0f;
        float numTotal = 0.0f;
        int flatWater = 0;
        int flatLava = 0;
        int flatLow = 0;
        int flatHigh = 0;
        int minWorldY = world.getMinHeight();

        for (int x = xMin; x <= xMax; x += SITE_SAMPLE_STEP) {
            for (int z = zMin; z <= zMax; z += SITE_SAMPLE_STEP) {
                if (!world.isChunkLoaded(x >> 4, z >> 4)) {
                    continue;
                }
                numTotal++;
                int topSolidY = world.getHighestBlockYAt(x, z, HeightMap.MOTION_BLOCKING_NO_LEAVES);
                int nmsY = topSolidY + 1;
                if (nmsY < yMin && nmsY > minWorldY) {
                    flatLow++;
                } else if (nmsY > yMax) {
                    flatHigh++;
                } else {
                    numGood++;
                    Block surfaceBlock = world.getBlockAt(x, Math.max(minWorldY, topSolidY), z);
                    Block aboveBlock = world.getBlockAt(x, Math.min(world.getMaxHeight() - 1, nmsY), z);
                    boolean hasLava = surfaceBlock.getType() == Material.LAVA || aboveBlock.getType() == Material.LAVA;
                    if (hasLava) {
                        flatLava++;
                    } else if (isWaterOrWaterlogged(surfaceBlock) || isWaterOrWaterlogged(aboveBlock)) {
                        flatWater++;
                    }
                }
            }
        }

        numGood = numGood - flatLava - flatWater;
        if (numTotal < 100.0f) {
            return false;
        }
        float quota = numGood / numTotal;
        int maxWater = Math.max(12, Math.round(numTotal * SITE_MAX_WATER_RATIO));
        int maxSlope = Math.max(10, Math.round(numTotal * SITE_MAX_SLOPE_RATIO));
        if (quota > statBestQuota) {
            statBestQuota = quota;
            statBestReason = String.format(Locale.ROOT, "(%d,%d) q=%.3f low=%d/%d high=%d/%d water=%d/%d lava=%d n=%.0f",
                    cx, cz, quota, flatLow, maxSlope, flatHigh, maxSlope, flatWater, maxWater, flatLava, numTotal);
        }
        return quota >= SITE_MIN_QUOTA
                && flatLow <= maxSlope
                && flatHigh <= maxSlope
                && flatLava < SITE_MAX_LAVA_BLOCKS
                && flatWater <= maxWater;
    }

    private static boolean isWaterOrWaterlogged(Block b) {
        Material m = b.getType();
        if (m == Material.WATER || m == Material.KELP || m == Material.KELP_PLANT
                || m == Material.SEAGRASS || m == Material.TALL_SEAGRASS || m == Material.BUBBLE_COLUMN) {
            return true;
        }
        BlockData data = b.getBlockData();
        return data instanceof Waterlogged wl && wl.isWaterlogged();
    }

    private void startPlacement(World world, int targetCenterX, int targetCenterZ, String biomeKey, CommandSender feedback) {
        if (activeJob != null) {
            if (feedback != null) {
                feedback.sendMessage("§e[万神殿] 当前正在生成万神殿中，请稍候片刻...");
            }
            return;
        }
        PantheonBlueprint bp = loadBlueprintFromResources();
        if (bp == null) {
            plugin.getLogger().severe("[Pantheon] Failed to load bundled " + RESOURCE_PATH + "!");
            if (feedback != null) {
                feedback.sendMessage("§c[万神殿] 蓝图资源 " + RESOURCE_PATH + " 加载失败，请检查插件构建。");
            }
            return;
        }

        this.pendingPlacement = true;
        this.pendingWorld = world.getName();
        this.pendingCenterX = targetCenterX;
        this.pendingCenterZ = targetCenterZ;
        this.pendingBiome = biomeKey != null ? biomeKey : "";
        saveState(true);

        this.activeJob = new PlacementJob(world, bp, targetCenterX, targetCenterZ, this.pendingBiome, feedback);
        this.activeJob.start();
    }

    private void onPlacementFinished(PlacementJob job) {
        this.activeJob = null;
        this.pendingPlacement = false;
        this.pendingWorld = "";
        this.spawned = true;
        this.spawnedWorld = job.world.getName();
        this.centerX = job.centerX;
        this.baseY = job.baseY;
        this.centerZ = job.centerZ;
        this.originX = job.originX;
        this.originY = job.originY;
        this.originZ = job.originZ;
        this.spawnedBiome = job.biomeKey;
        this.spawnedAtMs = System.currentTimeMillis();
        this.loneBuildingQueue.clear();
        this.queuedCoarseCells.clear();
        this.resolvedChunks.clear();
        saveState(true);

        plugin.getLogger().info("[Pantheon] Completed Panthéon placement in " + spawnedWorld
                + " center=(" + centerX + "," + baseY + "," + centerZ + ")"
                + " origin=(" + originX + "," + originY + "," + originZ + ")"
                + " biome=" + spawnedBiome
                + " blocks=" + (job.bp.solidBlocks.size() + job.bp.attachedBlocks.size())
                + " signs=" + job.bp.signs.size()
                + " unprotected=true");

        if (job.feedback != null) {
            if (job.feedback instanceof Player p && p.isOnline() && p.getWorld().equals(job.world)) {
                Location loc = p.getLocation();
                Block feet = loc.getBlock();
                Block head = feet.getRelative(BlockFace.UP);
                if (!feet.isPassable() || !head.isPassable()) {
                    int safeY = job.world.getHighestBlockYAt(loc.getBlockX(), loc.getBlockZ(), HeightMap.MOTION_BLOCKING) + 1;
                    p.teleport(new Location(job.world, loc.getX(), safeY, loc.getZ(), loc.getYaw(), loc.getPitch()));
                }
            }
            job.feedback.sendMessage("§a[万神殿] 已完成生成！中心坐标 §f("
                    + centerX + ", " + baseY + ", " + centerZ + ") §7| §e无保护区，可自由探索与拆除。");
        }
        notifyNearbyPlayers(job.world, centerX, centerZ, job.nearbyAtStart);
    }

    /**
     * Faithful port of Millénaire's {@code VillageNotifier.notifySpawn}.
     */
    private void notifyNearbyPlayers(World world, int targetX, int targetZ, Set<java.util.UUID> extraRecipients) {
        long radiusSq = (long) NOTIFICATION_RADIUS * NOTIFICATION_RADIUS;
        for (Player player : world.getPlayers()) {
            if (plugin.isGeminiCatBotEntity(player)) {
                continue;
            }
            Location loc = player.getLocation();
            long dx = targetX - loc.getBlockX();
            long dz = targetZ - loc.getBlockZ();
            long distSq = dx * dx + dz * dz;
            if (distSq <= radiusSq || (extraRecipients != null && extraRecipients.contains(player.getUniqueId()))) {
                int dist = (int) Math.round(Math.sqrt(distSq));
                String dir = cardinalDirectionZh(loc.getBlockX(), loc.getBlockZ(), targetX, targetZ);
                player.sendMessage("§e✦ 发现新建筑：§6万神殿（Panthéon）§e位于 §f" + dir + " " + dist + " §e米处。");
            }
        }
    }

    private void tickDiscovery() {
        if (!spawned || activeJob != null) {
            return;
        }
        World world = Bukkit.getWorld(spawnedWorld);
        if (world == null) {
            return;
        }
        long radiusSq = (long) DISCOVERY_RADIUS * DISCOVERY_RADIUS;
        boolean changed = false;
        for (Player player : world.getPlayers()) {
            if (plugin.isGeminiCatBotEntity(player)) {
                continue;
            }
            String name = player.getName();
            if (discoveredBy.contains(name)) {
                continue;
            }
            Location loc = player.getLocation();
            long dx = centerX - loc.getBlockX();
            long dz = centerZ - loc.getBlockZ();
            if (dx * dx + dz * dz <= radiusSq) {
                discoveredBy.add(name);
                changed = true;
                player.playSound(loc, Sound.UI_TOAST_CHALLENGE_COMPLETE, 0.9f, 1.0f);
                player.sendMessage("§6✦ 发现千年村庄隐藏奇观：先贤祠·万神殿（Panthéon）！");
                player.sendMessage("§e此建筑不设防拆保护，内藏海量铁块、金块、青金石块、绿宝石块、玛雅金石砖与先贤名录，可自由探索或直接拆除带走~");
            }
        }
        if (changed) {
            saveState(false);
        }
    }

    boolean handleCommand(CommandSender sender, String[] args) {
        String sub = args.length == 0 ? "status" : args[0].toLowerCase(Locale.ROOT);
        if ("status".equals(sub)) {
            if (!spawned) {
                sender.sendMessage("§6[万神殿] §f自然刷新: " + (enabled ? "§a开启" : "§c关闭")
                        + " §7| §f当前状态: §e尚未刷新"
                        + (activeJob != null ? " §d(正在建造中...)" : ""));
                sender.sendMessage("§7刷新规则（原版千年村庄）：主世界新区块、距出生点 > "
                        + minDistanceFromSpawn + " 格、开阔平坦的平原/草原/沙漠/雪原，每个世界限量 1 座，无防拆保护。");
                return true;
            }
            String extra = "";
            if (sender instanceof Player p && p.getWorld().getName().equals(spawnedWorld)) {
                int dist = horizontalDistance(p.getLocation().getBlockX(), p.getLocation().getBlockZ(), centerX, centerZ);
                String dir = cardinalDirectionZh(p.getLocation().getBlockX(), p.getLocation().getBlockZ(), centerX, centerZ);
                extra = " §7| §e位于你的 " + dir + " 方向约 " + dist + " 米处";
            }
            sender.sendMessage("§6[万神殿] §a已在主世界生成！" + extra);
            if (sender.hasPermission("geminicat.pantheon.admin")) {
                sender.sendMessage("§7(OP 提示：运行 §f/millpantheon locate §7可查看精确坐标)");
            }
            return true;
        }

        if (!sender.hasPermission("geminicat.pantheon.admin")) {
            sender.sendMessage("§c你没有权限执行该万神殿管理子命令。");
            return true;
        }

        if ("locate".equals(sub)) {
            if (!spawned) {
                sender.sendMessage("§e[万神殿] 当前世界尚未生成万神殿（队列: " + loneBuildingQueue.size()
                        + ", 入队=" + statEnqueued + ", 待区块=" + statDeferredCoverage
                        + ", 群系拒=" + statRejBiome + ", 结构拒=" + statRejStructure
                        + ", 地形拒=" + statRejTerrain
                        + (statBestReason.isEmpty() ? "" : ", 最佳=" + statBestReason)
                        + "，自然刷新=" + enabled + "）。");
                return true;
            }
            sender.sendMessage("§6[万神殿] §f世界: §b" + spawnedWorld
                    + " §7| §f中心: §a(" + centerX + ", " + baseY + ", " + centerZ + ")"
                    + " §7| §f角点: §7(" + originX + ", " + originY + ", " + originZ + ")"
                    + " §7| §f群系: §e" + (spawnedBiome.isBlank() ? "unknown" : spawnedBiome)
                    + " §7| §f防拆保护: §c无（可自由拆除）");
            return true;
        }

        if ("toggle".equals(sub)) {
            if (args.length < 2) {
                sender.sendMessage("§e用法: /millpantheon toggle <on|off>");
                return true;
            }
            String mode = args[1].toLowerCase(Locale.ROOT);
            if ("on".equals(mode) || "true".equals(mode)) {
                enabled = true;
            } else if ("off".equals(mode) || "false".equals(mode)) {
                enabled = false;
            } else {
                sender.sendMessage("§e用法: /millpantheon toggle <on|off>");
                return true;
            }
            saveState(true);
            sender.sendMessage("§6[万神殿] §f野外自动刷新已设为: " + (enabled ? "§a开启" : "§c关闭"));
            return true;
        }

        if ("reset".equals(sub)) {
            if (activeJob != null) {
                activeJob.abortAndReleaseTickets();
                activeJob = null;
            }
            spawned = false;
            pendingPlacement = false;
            pendingWorld = "";
            discoveredBy.clear();
            loneBuildingQueue.clear();
            queuedCoarseCells.clear();
            saveState(true);
            sender.sendMessage("§e[万神殿] 已重置刷新状态（不会拆除已存在的建筑），探索新区块时可再次自然刷新。");
            return true;
        }

        if ("spawn".equals(sub)) {
            boolean force = args.length >= 2 && "force".equalsIgnoreCase(args[1]);
            if (spawned && !force) {
                sender.sendMessage("§e[万神殿] 本世界已存在万神殿 (" + centerX + "," + baseY + "," + centerZ
                        + ")。如确需在当前位置强制再生成一座，请使用 §f/millpantheon spawn force§e。");
                return true;
            }
            World world;
            int tx;
            int tz;
            int offset = force ? 2 : 1;
            if (sender instanceof Player player && args.length < offset + 2) {
                world = player.getWorld();
                tx = player.getLocation().getBlockX();
                tz = player.getLocation().getBlockZ();
            } else if (args.length >= offset + 2) {
                String worldName = args.length >= offset + 3 ? args[offset + 2] : "world";
                world = Bukkit.getWorld(worldName);
                if (world == null) {
                    world = Bukkit.getWorlds().isEmpty() ? null : Bukkit.getWorlds().get(0);
                }
                try {
                    tx = Integer.parseInt(args[offset]);
                    tz = Integer.parseInt(args[offset + 1]);
                } catch (Exception ex) {
                    sender.sendMessage("§e用法: /millpantheon spawn [force] [<x> <z> [world]]");
                    return true;
                }
            } else {
                sender.sendMessage("§e用法: 玩家执行 /millpantheon spawn [force]，控制台执行 /millpantheon spawn [force] <x> <z> [world]");
                return true;
            }
            if (world == null) {
                sender.sendMessage("§c未找到目标世界。");
                return true;
            }
            int sy = world.getHighestBlockYAt(tx, tz, HeightMap.MOTION_BLOCKING_NO_LEAVES);
            String bKey = biomeKeyOf(world.getBiome(tx, Math.max(world.getMinHeight(), sy), tz));
            sender.sendMessage("§6[万神殿] §f正在 (" + tx + ", " + tz + ") 分帧平地并生成万神殿（约 2 秒）...");
            startPlacement(world, tx, tz, bKey, sender);
            return true;
        }

        sender.sendMessage("§e用法: /millpantheon <status|locate|spawn [force]|reset|toggle <on|off>>");
        return true;
    }

    private PantheonBlueprint loadBlueprintFromResources() {
        try (InputStream raw = plugin.getResource(RESOURCE_PATH)) {
            if (raw == null) {
                return null;
            }
            try (GZIPInputStream gz = new GZIPInputStream(raw);
                 BufferedReader reader = new BufferedReader(new InputStreamReader(gz, StandardCharsets.UTF_8))) {
                JsonObject obj = JsonParser.parseReader(reader).getAsJsonObject();
                int width = obj.has("width") ? obj.get("width").getAsInt() : DEFAULT_WIDTH;
                int height = obj.has("height") ? obj.get("height").getAsInt() : DEFAULT_HEIGHT;
                int depth = obj.has("depth") ? obj.get("depth").getAsInt() : DEFAULT_DEPTH;
                int groundLevel = obj.has("groundLevel") ? obj.get("groundLevel").getAsInt() : DEFAULT_GROUND_LEVEL;
                int areaToClear = obj.has("areaToClear") ? obj.get("areaToClear").getAsInt() : DEFAULT_AREA_TO_CLEAR;

                JsonArray palArr = obj.getAsJsonArray("palette");
                BlockData[] palette = new BlockData[palArr.size()];
                for (int i = 0; i < palArr.size(); i++) {
                    String spec = palArr.get(i).getAsString();
                    try {
                        palette[i] = Bukkit.createBlockData(spec);
                    } catch (Exception ex) {
                        plugin.getLogger().warning("[Pantheon] Fallback blockdata for '" + spec + "': " + ex.getMessage());
                        palette[i] = Material.STONE.createBlockData();
                    }
                }

                List<int[]> solidBlocks = parseBlockList(obj.getAsJsonArray("blocks"));
                List<int[]> attachedBlocks = parseBlockList(obj.getAsJsonArray("attachedBlocks"));

                List<SignSpec> signs = new ArrayList<>();
                if (obj.has("signs") && obj.get("signs").isJsonArray()) {
                    for (JsonElement el : obj.getAsJsonArray("signs")) {
                        JsonObject s = el.getAsJsonObject();
                        int sx = s.get("x").getAsInt();
                        int sy = s.get("y").getAsInt();
                        int sz = s.get("z").getAsInt();
                        String facing = s.has("facing") ? s.get("facing").getAsString() : "north";
                        String[] lines = new String[] { "", "", "", "" };
                        if (s.has("lines") && s.get("lines").isJsonArray()) {
                            JsonArray la = s.getAsJsonArray("lines");
                            for (int li = 0; li < Math.min(4, la.size()); li++) {
                                lines[li] = la.get(li).getAsString();
                            }
                        }
                        signs.add(new SignSpec(sx, sy, sz, facing, lines));
                    }
                }

                ChestSpec chest = null;
                if (obj.has("chest") && obj.get("chest").isJsonObject()) {
                    JsonObject c = obj.getAsJsonObject("chest");
                    chest = new ChestSpec(
                            c.get("x").getAsInt(),
                            c.get("y").getAsInt(),
                            c.get("z").getAsInt(),
                            c.has("facing") ? c.get("facing").getAsString() : "north"
                    );
                }

                return new PantheonBlueprint(width, height, depth, groundLevel, areaToClear, palette, solidBlocks, attachedBlocks, signs, chest);
            }
        } catch (Exception ex) {
            plugin.getLogger().warning("[Pantheon] Error reading " + RESOURCE_PATH + ": " + ex.getMessage());
            return null;
        }
    }

    private static List<int[]> parseBlockList(JsonArray arr) {
        List<int[]> out = new ArrayList<>(arr != null ? arr.size() : 0);
        if (arr == null) {
            return out;
        }
        for (JsonElement el : arr) {
            JsonArray tuple = el.getAsJsonArray();
            out.add(new int[] {
                    tuple.get(0).getAsInt(),
                    tuple.get(1).getAsInt(),
                    tuple.get(2).getAsInt(),
                    tuple.get(3).getAsInt()
            });
        }
        return out;
    }

    private synchronized void loadState() {
        if (!stateFile.exists()) {
            saveState(true);
            return;
        }
        try {
            String raw = Files.readString(stateFile.toPath(), StandardCharsets.UTF_8);
            JsonObject obj = JsonParser.parseString(raw).getAsJsonObject();
            if (obj.has("enabled")) enabled = obj.get("enabled").getAsBoolean();
            if (obj.has("spawned")) spawned = obj.get("spawned").getAsBoolean();
            if (obj.has("world")) spawnedWorld = obj.get("world").getAsString();
            if (obj.has("centerX")) centerX = obj.get("centerX").getAsInt();
            if (obj.has("baseY")) baseY = obj.get("baseY").getAsInt();
            if (obj.has("centerZ")) centerZ = obj.get("centerZ").getAsInt();
            if (obj.has("originX")) originX = obj.get("originX").getAsInt();
            if (obj.has("originY")) originY = obj.get("originY").getAsInt();
            if (obj.has("originZ")) originZ = obj.get("originZ").getAsInt();
            if (obj.has("biome")) spawnedBiome = obj.get("biome").getAsString();
            if (obj.has("spawnedAtMs")) spawnedAtMs = obj.get("spawnedAtMs").getAsLong();
            if (obj.has("minDistanceFromSpawn")) {
                minDistanceFromSpawn = Math.max(0, obj.get("minDistanceFromSpawn").getAsInt());
            }
            if (obj.has("radius")) {
                validationRadius = Math.max(48, Math.min(200, obj.get("radius").getAsInt()));
            }
            if (obj.has("pendingPlacement")) pendingPlacement = obj.get("pendingPlacement").getAsBoolean();
            if (obj.has("pendingWorld")) pendingWorld = obj.get("pendingWorld").getAsString();
            if (obj.has("pendingCenterX")) pendingCenterX = obj.get("pendingCenterX").getAsInt();
            if (obj.has("pendingCenterZ")) pendingCenterZ = obj.get("pendingCenterZ").getAsInt();
            if (obj.has("pendingBiome")) pendingBiome = obj.get("pendingBiome").getAsString();
            discoveredBy.clear();
            if (obj.has("discoveredBy") && obj.get("discoveredBy").isJsonArray()) {
                for (JsonElement el : obj.getAsJsonArray("discoveredBy")) {
                    if (el.isJsonPrimitive()) {
                        discoveredBy.add(el.getAsString());
                    }
                }
            }
        } catch (Exception ex) {
            plugin.getLogger().warning("[Pantheon] Failed to load pantheon.json: " + ex.getMessage());
        }
    }

    private void saveState(boolean forceSync) {
        JsonObject obj = new JsonObject();
        obj.addProperty("enabled", enabled);
        obj.addProperty("spawned", spawned);
        obj.addProperty("world", spawnedWorld);
        obj.addProperty("centerX", centerX);
        obj.addProperty("baseY", baseY);
        obj.addProperty("centerZ", centerZ);
        obj.addProperty("originX", originX);
        obj.addProperty("originY", originY);
        obj.addProperty("originZ", originZ);
        obj.addProperty("biome", spawnedBiome);
        obj.addProperty("spawnedAtMs", spawnedAtMs);
        obj.addProperty("minDistanceFromSpawn", minDistanceFromSpawn);
        obj.addProperty("radius", validationRadius);
        obj.addProperty("pendingPlacement", pendingPlacement);
        obj.addProperty("pendingWorld", pendingWorld);
        obj.addProperty("pendingCenterX", pendingCenterX);
        obj.addProperty("pendingCenterZ", pendingCenterZ);
        obj.addProperty("pendingBiome", pendingBiome);
        JsonArray disc = new JsonArray();
        for (String name : discoveredBy) {
            disc.add(name);
        }
        obj.add("discoveredBy", disc);
        plugin.writeJsonFileAtomically(stateFile, gson.toJson(obj), "pantheon.json", forceSync);
    }

    private static String biomeKeyOf(Biome biome) {
        if (biome == null) return "";
        try {
            return biome.getKey().getKey().toLowerCase(Locale.ROOT);
        } catch (Exception ignored) {
            return biome.toString().toLowerCase(Locale.ROOT);
        }
    }

    private static long packCell(int x, int z) {
        return (((long) x) << 32) | (z & 0xffffffffL);
    }

    private static int horizontalDistance(int x1, int z1, int x2, int z2) {
        double dx = x2 - x1;
        double dz = z2 - z1;
        return (int) Math.round(Math.sqrt(dx * dx + dz * dz));
    }

    private static String cardinalDirectionZh(int fromX, int fromZ, int toX, int toZ) {
        double dx = toX - fromX;
        double dz = toZ - fromZ;
        double angle = Math.toDegrees(Math.atan2(dx, -dz));
        if (angle < 0.0) {
            angle += 360.0;
        }
        int sector = (int) Math.floor((angle + 22.5) / 45.0) % 8;
        return DIRECTIONS_ZH[sector];
    }

    private static int computeOffsetComponent(int worldCoord, int originCoord, int size) {
        if (worldCoord < originCoord) {
            return originCoord - worldCoord;
        }
        return worldCoord >= originCoord + size ? worldCoord - (originCoord + size) + 1 : 0;
    }

    private static int scanColumnGroundHeight(World world, int x, int z) {
        int minY = world.getMinHeight();
        int topY = world.getHighestBlockYAt(x, z, HeightMap.WORLD_SURFACE);
        for (int cy = Math.min(world.getMaxHeight() - 1, topY); cy > minY; cy--) {
            Block b = world.getBlockAt(x, cy, z);
            Material m = b.getType();
            if (m.isAir() || isLeavesOrLogOrMushroom(m) || b.isPassable() || b.isLiquid()) {
                continue;
            }
            if (m.isOccluding() || m.isSolid()) {
                return cy + 1;
            }
        }
        return SITE_SEA_LEVEL;
    }

    private static boolean isLeavesOrLogOrMushroom(Material m) {
        return Tag.LEAVES.isTagged(m)
                || Tag.LOGS.isTagged(m)
                || m == Material.MUSHROOM_STEM
                || m == Material.BROWN_MUSHROOM_BLOCK
                || m == Material.RED_MUSHROOM_BLOCK;
    }

    private static boolean isDecorativePlant(Material m) {
        return Tag.FLOWERS.isTagged(m)
                || Tag.SMALL_FLOWERS.isTagged(m)
                || Tag.SAPLINGS.isTagged(m)
                || m == Material.SHORT_GRASS
                || m == Material.TALL_GRASS
                || m == Material.FERN
                || m == Material.LARGE_FERN
                || m == Material.DEAD_BUSH
                || m == Material.SNOW
                || m == Material.CACTUS
                || m == Material.SUGAR_CANE;
    }

    private static boolean isFallingMaterial(Material m) {
        return m == Material.SAND || m == Material.RED_SAND || m == Material.GRAVEL;
    }

    private static Material resolveSurfaceMaterial(World world, int x, int z, int groundY) {
        int minY = world.getMinHeight();
        for (int y = groundY; y >= Math.max(minY, groundY - 5); y--) {
            Material m = world.getBlockAt(x, y, z).getType();
            if (m == Material.SAND || m == Material.RED_SAND || m == Material.GRAVEL
                    || m == Material.GRASS_BLOCK || m == Material.MYCELIUM
                    || m == Material.TERRACOTTA || m == Material.RED_SANDSTONE) {
                return m;
            }
            if (m == Material.DIRT || m == Material.COARSE_DIRT || m == Material.PODZOL
                    || m == Material.STONE || m == Material.DEEPSLATE
                    || m == Material.GRANITE || m == Material.DIORITE || m == Material.ANDESITE) {
                return Material.GRASS_BLOCK;
            }
        }
        return Material.GRASS_BLOCK;
    }

    private static Material resolveSubSurfaceMaterial(World world, int x, int z, int groundY) {
        int minY = world.getMinHeight();
        for (int y = groundY; y >= Math.max(minY, groundY - 5); y--) {
            Material m = world.getBlockAt(x, y, z).getType();
            if (m == Material.SAND) return Material.SANDSTONE;
            if (m == Material.RED_SAND) return Material.RED_SANDSTONE;
            if (m == Material.GRAVEL || m == Material.RED_SANDSTONE || m == Material.TERRACOTTA
                    || m == Material.STONE || m == Material.DEEPSLATE
                    || m == Material.GRANITE || m == Material.DIORITE || m == Material.ANDESITE) {
                return m;
            }
            if (m == Material.DIRT || m == Material.GRASS_BLOCK || m == Material.PODZOL
                    || m == Material.COARSE_DIRT || m == Material.MYCELIUM) {
                return Material.DIRT;
            }
        }
        return Material.DIRT;
    }

    private static boolean isAdjacentToWater(World world, int x, int y, int z) {
        return world.getBlockAt(x, y, z - 1).getType() == Material.WATER
                || world.getBlockAt(x, y, z + 1).getType() == Material.WATER
                || world.getBlockAt(x + 1, y, z).getType() == Material.WATER
                || world.getBlockAt(x - 1, y, z).getType() == Material.WATER;
    }

    private record LBCandidate(
            String worldName,
            int x,
            int z,
            long coarseKey,
            long distToSpawnSq,
            long enqueuedTick,
            long retryAfterTick
    ) {}

    private record SignSpec(int x, int y, int z, String facing, String[] lines) {}

    private record ChestSpec(int x, int y, int z, String facing) {}

    private record PantheonBlueprint(
            int width,
            int height,
            int depth,
            int groundLevel,
            int areaToClear,
            BlockData[] palette,
            List<int[]> solidBlocks,
            List<int[]> attachedBlocks,
            List<SignSpec> signs,
            ChestSpec chest
    ) {}

    /**
     * Tick-sliced placement job implementing Millénaire's {@code TerrainPreparer},
     * {@code BuildingPlacer}, {@code PanelPlacer#fillHoFSigns}, and chest scroll.
     */
    private final class PlacementJob {
        private final World world;
        private final PantheonBlueprint bp;
        private final int centerX;
        private final int centerZ;
        private final String biomeKey;
        private final CommandSender feedback;

        private final int originX;
        private final int originZ;
        private final int startX;
        private final int endX;
        private final int startZ;
        private final int endZ;
        private final int gridW;
        private final int gridD;
        private final int totalColumns;

        private final Material[] surfaceGrid;
        private final Material[] subSurfaceGrid;
        private final Set<java.util.UUID> nearbyAtStart = new HashSet<>();
        private final List<long[]> ticketedChunks = new ArrayList<>();

        private int phase = 0; // 0=scanSurface, 1=flattenTerrain, 2=solidBlocks, 3=attached+signs+finish
        private int colCursor = 0;
        private int blockCursor = 0;
        private long altitudeSum = 0L;
        private int baseY = SITE_SEA_LEVEL;
        private int originY = SITE_SEA_LEVEL - 1;
        private BukkitTask task;

        PlacementJob(World world, PantheonBlueprint bp, int centerX, int centerZ, String biomeKey, CommandSender feedback) {
            this.world = world;
            this.bp = bp;
            this.centerX = centerX;
            this.centerZ = centerZ;
            this.biomeKey = biomeKey;
            this.feedback = feedback;
            this.originX = centerX - (bp.width / 2);
            this.originZ = centerZ - (bp.depth / 2);
            this.startX = originX - bp.areaToClear;
            this.endX = originX + bp.width + bp.areaToClear;
            this.startZ = originZ - bp.areaToClear;
            this.endZ = originZ + bp.depth + bp.areaToClear;
            this.gridW = endX - startX;
            this.gridD = endZ - startZ;
            this.totalColumns = gridW * gridD;
            this.surfaceGrid = new Material[totalColumns];
            this.subSurfaceGrid = new Material[totalColumns];
        }

        void start() {
            long notifyRadSq = (long) NOTIFICATION_RADIUS * NOTIFICATION_RADIUS;
            for (Player p : world.getPlayers()) {
                if (plugin.isGeminiCatBotEntity(p)) continue;
                long dx = centerX - p.getLocation().getBlockX();
                long dz = centerZ - p.getLocation().getBlockZ();
                if (dx * dx + dz * dz <= notifyRadSq) {
                    nearbyAtStart.add(p.getUniqueId());
                }
            }
            int minChunkX = (startX - 2) >> 4;
            int maxChunkX = (endX + 2) >> 4;
            int minChunkZ = (startZ - 2) >> 4;
            int maxChunkZ = (endZ + 2) >> 4;
            for (int cx = minChunkX; cx <= maxChunkX; cx++) {
                for (int cz = minChunkZ; cz <= maxChunkZ; cz++) {
                    world.getChunkAt(cx, cz);
                    if (world.addPluginChunkTicket(cx, cz, plugin)) {
                        ticketedChunks.add(new long[] { cx, cz });
                    }
                }
            }
            this.task = Bukkit.getScheduler().runTaskTimer(plugin, this::tick, 1L, 1L);
        }

        void abortAndReleaseTickets() {
            if (task != null) {
                task.cancel();
                task = null;
            }
            releaseTickets();
        }

        private void releaseTickets() {
            for (long[] pair : ticketedChunks) {
                try {
                    world.removePluginChunkTicket((int) pair[0], (int) pair[1], plugin);
                } catch (Exception ignored) {
                }
            }
            ticketedChunks.clear();
        }

        private void tick() {
            try {
                if (phase == 0) {
                    tickSurfaceScan();
                } else if (phase == 1) {
                    tickTerrainFlatten();
                } else if (phase == 2) {
                    tickSolidBlocks();
                } else {
                    tickAttachedSignsAndFinish();
                }
            } catch (Exception ex) {
                plugin.getLogger().severe("[Pantheon] Placement job failed at phase " + phase + ": " + ex.getMessage());
                abortAndReleaseTickets();
                PantheonManager.this.activeJob = null;
            }
        }

        private void tickSurfaceScan() {
            int limit = Math.min(totalColumns, colCursor + SURFACE_SCAN_COLUMNS_PER_TICK);
            while (colCursor < limit) {
                int ix = colCursor / gridD;
                int iz = colCursor % gridD;
                int wx = startX + ix;
                int wz = startZ + iz;
                int groundY = scanColumnGroundHeight(world, wx, wz);
                altitudeSum += groundY;
                surfaceGrid[colCursor] = resolveSurfaceMaterial(world, wx, wz, groundY);
                subSurfaceGrid[colCursor] = resolveSubSurfaceMaterial(world, wx, wz, groundY);
                colCursor++;
            }
            if (colCursor >= totalColumns) {
                int avgY = totalColumns > 0 ? Math.round((float) altitudeSum / totalColumns) : SITE_SEA_LEVEL;
                int minAllowed = world.getMinHeight() + FOUNDATION_DEPTH + 2;
                int maxAllowed = world.getMaxHeight() - bp.height - 4;
                this.baseY = Math.max(minAllowed, Math.min(maxAllowed, avgY));
                this.originY = this.baseY + bp.groundLevel;
                this.colCursor = 0;
                this.phase = 1;
            }
        }

        private void tickTerrainFlatten() {
            int limit = Math.min(totalColumns, colCursor + TERRAIN_COLUMNS_PER_TICK);
            int foundationBottom = Math.max(world.getMinHeight() + 1, baseY - FOUNDATION_DEPTH);
            int maxWorldY = world.getMaxHeight() - 1;

            while (colCursor < limit) {
                int ix = colCursor / gridD;
                int iz = colCursor % gridD;
                int wx = startX + ix;
                int wz = startZ + iz;
                Material surfMat = surfaceGrid[colCursor];
                Material subMat = subSurfaceGrid[colCursor];

                int offsetX = computeOffsetComponent(wx, originX, bp.width);
                int offsetZ = computeOffsetComponent(wz, originZ, bp.depth);
                int offset = Math.max(offsetX, offsetZ);
                if (Math.abs(offsetX - offsetZ) < 3) {
                    offset++;
                }
                offset--;

                boolean isInside = wx >= originX && wx < originX + bp.width
                        && wz >= originZ && wz < originZ + bp.depth;
                boolean isSideBorder = wx == startX || wx == endX - 1 || wz == startZ || wz == endZ - 1;

                // 1. Clear terrain & trees above baseY (exact Millénaire TerrainTraversal stepped profile)
                int highestSurface = world.getHighestBlockYAt(wx, wz, HeightMap.WORLD_SURFACE);
                int colTop = Math.min(maxWorldY, Math.min(highestSurface, baseY + bp.height + CLEAR_ABOVE_MARGIN));
                for (int y = colTop; y >= baseY; y--) {
                    int deltaY = y - baseY;
                    Block block = world.getBlockAt(wx, y, wz);
                    Material m = block.getType();
                    if (m.isAir()) {
                        continue;
                    }
                    if (deltaY >= offset - 2) {
                        if (!isInside) {
                            boolean isBorder = deltaY == offset - 2 || deltaY == 0 || isSideBorder;
                            if (isBorder && !isDecorativePlant(m) && !Tag.LEAVES.isTagged(m) && isAdjacentToWater(world, wx, y, wz)) {
                                block.setType(subMat, false);
                            } else if (!isDecorativePlant(m) || deltaY == 0) {
                                block.setType(Material.AIR, false);
                            }
                        } else {
                            block.setType(Material.AIR, false);
                        }
                    } else if (isLeavesOrLogOrMushroom(m)) {
                        block.setType(Material.AIR, false);
                    }
                }

                // 2. Fill solid foundation below baseY (keeps y = baseY - 1 solid under the preserve_ground base layer)
                for (int y = foundationBottom; y < baseY; y++) {
                    int depthBelowBase = baseY - y;
                    Block block = world.getBlockAt(wx, y, wz);
                    Material m = block.getType();
                    if (isInside) {
                        if (PRESERVED_FOUNDATION_MATERIALS.contains(m)) {
                            if (isFallingMaterial(m)) {
                                block.setType(Material.DIRT, false);
                            }
                        } else if (m.isAir() || block.isLiquid() || isLeavesOrLogOrMushroom(m) || !m.isOccluding()) {
                            block.setType(y == baseY - 1 ? (isFallingMaterial(surfMat) ? Material.DIRT : surfMat) : subMat, false);
                        }
                    } else if (depthBelowBase > offset) {
                        if (!PRESERVED_FOUNDATION_MATERIALS.contains(m)
                                && (m.isAir() || block.isLiquid() || isLeavesOrLogOrMushroom(m) || !m.isOccluding())) {
                            block.setType(subMat, false);
                        }
                    } else if (depthBelowBase >= offset - 1) {
                        if (!PRESERVED_FOUNDATION_MATERIALS.contains(m)
                                && (m.isAir() || block.isLiquid() || isLeavesOrLogOrMushroom(m) || !m.isOccluding())) {
                            block.setType(surfMat, false);
                        }
                    } else if (isLeavesOrLogOrMushroom(m)) {
                        block.setType(Material.AIR, false);
                    }
                }
                colCursor++;
            }

            if (colCursor >= totalColumns) {
                this.blockCursor = 0;
                this.phase = 2;
            }
        }

        private void tickSolidBlocks() {
            List<int[]> list = bp.solidBlocks;
            int limit = Math.min(list.size(), blockCursor + SOLID_BLOCKS_PER_TICK);
            BlockData[] palette = bp.palette;
            while (blockCursor < limit) {
                int[] b = list.get(blockCursor);
                Block target = world.getBlockAt(originX + b[0], originY + b[1], originZ + b[2]);
                target.setBlockData(palette[b[3]], false);
                blockCursor++;
            }
            if (blockCursor >= list.size()) {
                this.phase = 3;
            }
        }

        private void tickAttachedSignsAndFinish() {
            // 1. Place dependent/attached blocks (iron doors, pressure plates, buttons, ladders, end rods, chest)
            BlockData[] palette = bp.palette;
            for (int[] b : bp.attachedBlocks) {
                Block target = world.getBlockAt(originX + b[0], originY + b[1], originZ + b[2]);
                target.setBlockData(palette[b[3]], false);
            }

            // 2. Place all 104 authentic Millénaire Hall of Fame wall signs (waxed)
            for (SignSpec sp : bp.signs) {
                Block target = world.getBlockAt(originX + sp.x, originY + sp.y, originZ + sp.z);
                try {
                    BlockData signData = Bukkit.createBlockData("minecraft:oak_wall_sign[facing=" + sp.facing + "]");
                    target.setBlockData(signData, false);
                    if (target.getState() instanceof Sign signState) {
                        SignSide front = signState.getSide(Side.FRONT);
                        for (int i = 0; i < 4; i++) {
                            front.line(i, Component.text(sp.lines[i] != null ? sp.lines[i] : ""));
                        }
                        signState.setWaxed(true);
                        signState.update(true, false);
                    }
                } catch (Exception ex) {
                    plugin.getLogger().warning("[Pantheon] Sign placement warning at ("
                            + sp.x + "," + sp.y + "," + sp.z + "): " + ex.getMessage());
                }
            }

            // 3. Populate the central Pantheon chest with a commemorative Millénaire chronicle book
            if (bp.chest != null) {
                Block chestBlock = world.getBlockAt(originX + bp.chest.x, originY + bp.chest.y, originZ + bp.chest.z);
                if (chestBlock.getState() instanceof Container container) {
                    container.getInventory().addItem(createCommemorativeBook());
                }
            }

            // 4. Clean up stray dropped items and despawn hostile mobs inside the monument (tag: despawnallmobs)
            BoundingBox box = new BoundingBox(
                    startX, Math.max(world.getMinHeight(), originY - 2), startZ,
                    endX, Math.min(world.getMaxHeight(), originY + bp.height + 6), endZ
            );
            for (Entity entity : world.getNearbyEntities(box)) {
                if (entity instanceof Item || entity instanceof Monster) {
                    entity.remove();
                }
            }

            if (task != null) {
                task.cancel();
                task = null;
            }
            releaseTickets();
            onPlacementFinished(this);
        }

        private ItemStack createCommemorativeBook() {
            ItemStack book = new ItemStack(Material.WRITTEN_BOOK, 1);
            if (book.getItemMeta() instanceof BookMeta meta) {
                meta.setTitle("先贤祠·万神殿志");
                meta.setAuthor("Millénaire");
                meta.addPages(
                        Component.text("§6§l先贤祠 · 万神殿\n§8(Panthéon)\n\n§0欢迎踏入千年村庄（Millénaire）传说中的隐藏奇观！\n\n这座宏伟的纯白殿堂原本用于铭记为千年村庄做出贡献的创作者与赞助者。"),
                        Component.text("§0殿堂回廊中陈列着 §9104 块先贤名录§0，记载了 Kinniken 与历代文化作者的名字。\n\n§2【隐藏福利提示】\n§0本建筑不设任何防拆或防爆保护，殿内数千块铁块、金块、青金石块、绿宝石块与玛雅金石砖均可自由开采带走！"),
                        Component.text("§8坐标记录：\n§0世界：" + world.getName()
                                + "\n中心：(" + centerX + ", " + baseY + ", " + centerZ + ")"
                                + "\n群系：" + (biomeKey.isBlank() ? "overworld" : biomeKey)
                                + "\n\n§5愿你与 GeminiCat 旅途愉快~")
                );
                book.setItemMeta(meta);
            }
            return book;
        }
    }
}
