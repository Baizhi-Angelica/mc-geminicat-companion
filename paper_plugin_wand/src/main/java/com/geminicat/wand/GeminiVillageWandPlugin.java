package com.geminicat.wand;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.destroystokyo.paper.event.player.PlayerArmorChangeEvent;
import com.google.gson.JsonParser;
import io.papermc.paper.event.player.PlayerTrackEntityEvent;
import org.bukkit.Axis;
import org.bukkit.Bukkit;
import org.bukkit.Color;
import org.bukkit.Instrument;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Note;
import org.bukkit.Particle;
import org.bukkit.Registry;
import org.bukkit.Sound;
import org.bukkit.SoundCategory;
import org.bukkit.World;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeInstance;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.BlockState;
import org.bukkit.block.Container;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.data.Directional;
import org.bukkit.block.data.FaceAttachable;
import org.bukkit.block.data.Orientable;
import org.bukkit.block.data.Rotatable;
import org.bukkit.block.data.type.Bed;
import org.bukkit.block.data.type.Door;
import org.bukkit.block.data.type.Lantern;
import org.bukkit.block.data.type.NoteBlock;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.command.ConsoleCommandSender;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.entity.BlockDisplay;
import org.bukkit.entity.Creeper;
import org.bukkit.entity.Display;
import org.bukkit.entity.EnderDragon;
import org.bukkit.entity.Enderman;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Item;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.TextDisplay;
import org.bukkit.entity.Wither;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockPhysicsEvent;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.block.NotePlayEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.entity.EntityTargetLivingEntityEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.player.PlayerAdvancementDoneEvent;
import org.bukkit.GameMode;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerFishEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.event.world.TimeSkipEvent;
import org.bukkit.inventory.DoubleChestInventory;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemFlag;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.Damageable;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.inventory.meta.components.EquippableComponent;
import org.bukkit.inventory.meta.components.FoodComponent;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.scheduler.BukkitRunnable;
import org.bukkit.scheduler.BukkitTask;
import org.bukkit.util.BoundingBox;
import org.bukkit.util.Transformation;
import org.bukkit.util.Vector;
import org.joml.AxisAngle4f;
import org.joml.Vector3f;

import java.io.File;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.EnumMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.atomic.AtomicBoolean;

public final class GeminiVillageWandPlugin extends JavaPlugin implements Listener {

    private String botBaseUrl;
    private static final String GUI_TITLE = "§6✦ 千年村庄 · 营造与升级总览 ✦";
    private static final String WAND_DISPLAY_NAME = "§6✦ 千年村庄·营造权杖 ✦";
    private static final String MARVEL_WAND_DISPLAY_NAME = "§d✦ 诺曼奇观·巴黎圣母院专属权杖 ✦";
    private static final String NOTRE_DAME_ID = "norman_notre_dame";
    private static final BlueprintSummary NOTRE_DAME_SUMMARY = new BlueprintSummary(
            NOTRE_DAME_ID,
            "诺曼奇观·巴黎圣母院",
            "norman",
            "END_ROD",
            48,
            53,
            112,
            1,
            0,
            -1,
            "marvel",
            "",
            ""
    );
    private static final long CATALOG_CACHE_TTL_MS = 10_000L;
    private static final long CONFIRM_WINDOW_MS = 12_000L;
    private static final int PREVIEW_MAX_TICKS = (int) (CONFIRM_WINDOW_MS / 50L); // 240 ticks = 12 seconds at 20 TPS
    private static final int MAX_HOLOGRAM_BLOCKS = 650;
    private static final int MAX_MARVEL_HOLOGRAM_BLOCKS = 900;
    private static final Transformation HOLOGRAM_TRANSFORM = new Transformation(
            new Vector3f(0.07f, 0.07f, 0.07f),
            new AxisAngle4f(),
            new Vector3f(0.86f, 0.86f, 0.86f),
            new AxisAngle4f()
    );
    private static final Color BUILD_HOLOGRAM_GLOW = Color.fromRGB(0x55E6FF);
    private static final Color UPGRADE_HOLOGRAM_GLOW = Color.fromRGB(0xD88CFF);
    private static final Color MARVEL_HOLOGRAM_GLOW = Color.fromRGB(0xFFD966);
    private static final Set<Instrument> MILLENAIRE_INSTRUMENTS = Set.of(
            Instrument.BANJO,
            Instrument.DIDGERIDOO,
            Instrument.COW_BELL,
            Instrument.IRON_XYLOPHONE
    );
    private static final List<String> SAMPLE_PACK_IDS = List.of(
            "timber_frame_cross",
            "timber_frame_plain",
            "thatch",
            "byzantine_mosaic_red",
            "paper_wall"
    );
    // 必须与 bot/scripts/build_cpm_catgirl_assets.py 中 AUTHENTIC_FOXDREAM_ANIMATIONS -> Block 23 手势 ID (1..18) 严格一致
    private static final Map<String, Integer> CPM_GESTURE_IDS = Map.ofEntries(
            Map.entry("offer_food", 1),
            Map.entry("offer", 2),
            Map.entry("happy", 3),
            Map.entry("fed_happy", 4),
            Map.entry("clean_ears", 5),
            Map.entry("beg", 6),
            Map.entry("question", 7),
            Map.entry("cry", 8),
            Map.entry("angry", 9),
            Map.entry("illness", 10),
            Map.entry("shy", 11),
            Map.entry("request_pet", 12),
            Map.entry("request_hug", 13),
            Map.entry("complain", 14),
            Map.entry("peek", 15),
            Map.entry("starry", 16),
            Map.entry("sing", 17),
            Map.entry("sleepy", 18)
    );
    private volatile boolean cpmGestureBroadcastWarned = false;

    private static final int DEFAULT_SPAWN_PROTECTION_RADIUS = 32;
    private static final int DEFAULT_BUILDING_BUFFER = 8;
    private static final int MARVEL_BUILDING_BUFFER = 12;
    private static final int NOTRE_DAME_ADJACENCY_MARGIN = 2;
    private static final double CREEPER_REPEL_RADIUS = 10.0;
    private static final double CREEPER_FLEE_SPEED = 1.35;
    private static final long SHOP_RESTOCK_INTERVAL_MS = 3_600_000L;
    private static final int GUI_PAGE_SIZE = 45;

    private final Gson gson = new GsonBuilder().setPrettyPrinting().create();
    private final HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(3))
            .build();

    private NamespacedKey wandKey;
    private NamespacedKey blueprintKey;
    private NamespacedKey millBlockSpecKey;
    private NamespacedKey millFoodKey;
    private NamespacedKey millFoodUsesKey;
    private NamespacedKey millGearKey;
    private NamespacedKey marvelWandKey;
    private NamespacedKey marvelTokenKey;

    private final Map<String, MillBlockDef> millBlocksById = new LinkedHashMap<>();
    private final Map<String, MillBlockDef> millBlocksByStateKey = new LinkedHashMap<>();
    private final List<MillBlockDef> millBlocks = new ArrayList<>();
    private final Map<String, MillFoodDef> millFoodsById = new LinkedHashMap<>();
    private final List<MillFoodDef> millFoods = new ArrayList<>();
    private final Map<String, MillGearDef> millGearById = new LinkedHashMap<>();
    private final List<MillGearDef> millGear = new ArrayList<>();

    private final Map<UUID, PreviewState> activePreviews = new ConcurrentHashMap<>();
    private final Map<UUID, TextDisplay> activeEmoteDisplays = new ConcurrentHashMap<>();
    private final Map<UUID, BukkitTask> activeEmoteTasks = new ConcurrentHashMap<>();
    private final Map<UUID, String> activeEmoteIds = new ConcurrentHashMap<>();
    private final Map<UUID, OfferFoodState> activeOfferFoods = new ConcurrentHashMap<>();
    private final Set<UUID> claimOfferInFlight = ConcurrentHashMap.newKeySet();
    private final Map<UUID, Long> maidInteractCooldowns = new ConcurrentHashMap<>();
    private int creeperPathTickCounter = 0;
    private final Set<UUID> demolishModePlayers = ConcurrentHashMap.newKeySet();
    private final Map<UUID, List<BlueprintSummary>> playerGuiLayouts = new ConcurrentHashMap<>();
    private final Map<UUID, Integer> playerGuiPages = new ConcurrentHashMap<>();
    private final Set<String> runningDemolitions = new HashSet<>();
    private final Map<String, String> completedDemolitions = new LinkedHashMap<>();
    private final Map<String, ProtectedRegion> protectedRegions = new ConcurrentHashMap<>();
    private final Map<String, ShopBuildingRecord> shopBuildings = new ConcurrentHashMap<>();

    private File protectedRegionsFile;
    private File shopBuildingsFile;
    private File milestonesFile;
    private volatile int spawnProtectionRadius = DEFAULT_SPAWN_PROTECTION_RADIUS;
    private volatile String botUsername = "GeminiCat";
    private volatile boolean autoOpLocalPlayers = true;
    private volatile boolean dragonSlain = false;
    private volatile String dragonSlainAt = "";
    private volatile String dragonSlainBy = "";
    private volatile boolean notreDameWandGranted = false;
    private volatile String notreDameWandGrantedTo = "";
    private volatile String notreDameWandToken = "";
    private volatile boolean notreDameWandConsumed = false;
    private String notreDameJobId = "";
    private String cancelledMarvelId = "";
    private boolean refundPending;
    private volatile String notreDameBuiltAt = "";
    private volatile String notreDameAnchor = "";
    private volatile boolean notreDamePendingGrant = false;
    private volatile boolean notreDameConfirmPending = false;
    private BukkitTask creeperRepelTask;
    private BukkitTask shopRestockTask;
    private PantheonManager pantheonManager;
    private final Object fileIoLock = new Object();
    private int sleepSyncTickCounter = 0;
    private int armorHideTickCounter = 0;
    private volatile boolean hideBotArmor = true;
    private volatile boolean botArmorWasHidden = false;

    private volatile List<BlueprintSummary> cachedCatalog = defaultCatalog();
    private volatile long catalogFetchedAtMs = 0L;

    private String resolveBotBaseUrl() {
        String url = System.getProperty("geminicat.botControlUrl");
        if (url == null || url.isBlank()) url = System.getenv("BOT_CONTROL_URL");
        if (url == null || url.isBlank()) url = getConfig().getString("bot-control-url");
        if (url == null || url.isBlank()) {
            String port = System.getenv("BOT_CONTROL_PORT");
            url = (port == null || port.isBlank()) ? "http://127.0.0.1:8766" : "http://127.0.0.1:" + port;
        }
        URI uri = URI.create(url.trim());
        if (uri.getHost() == null || !("http".equalsIgnoreCase(uri.getScheme()) || "https".equalsIgnoreCase(uri.getScheme()))
                || uri.getQuery() != null || uri.getFragment() != null || uri.getUserInfo() != null) {
            throw new IllegalArgumentException("Invalid bot-control-url");
        }
        return uri.toString().replaceAll("/+$", "");
    }

    @Override
    public void onEnable() {
        botBaseUrl = resolveBotBaseUrl();
        this.wandKey = NamespacedKey.fromString("geminicat:village_wand");
        this.blueprintKey = NamespacedKey.fromString("geminicat:selected_blueprint");
        this.millBlockSpecKey = NamespacedKey.fromString("geminicat:mill_block_spec");
        this.millFoodKey = NamespacedKey.fromString("geminicat:mill_food");
        this.millFoodUsesKey = NamespacedKey.fromString("geminicat:mill_food_uses");
        this.millGearKey = NamespacedKey.fromString("geminicat:mill_gear");
        this.marvelWandKey = NamespacedKey.fromString("geminicat:notre_dame_wand");
        this.marvelTokenKey = NamespacedKey.fromString("geminicat:notre_dame_token");
        this.protectedRegionsFile = new File(getDataFolder(), "protected_regions.json");
        this.shopBuildingsFile = new File(getDataFolder(), "shop_buildings.json");
        this.milestonesFile = new File(getDataFolder(), "milestones.json");
        loadMillenaireBlocks();
        loadMillenaireFoods();
        loadMillenaireGear();
        loadProtectedRegions();
        loadShopBuildings();
        loadMilestones();
        this.pantheonManager = new PantheonManager(this, gson);
        this.pantheonManager.enable();
        Bukkit.getPluginManager().registerEvents(this, this);
        this.creeperRepelTask = Bukkit.getScheduler().runTaskTimer(this, this::tickCreeperRepel, 4L, 4L);
        this.shopRestockTask = Bukkit.getScheduler().runTaskTimer(this, this::tickShopRestocks, 200L, 1200L);
        Bukkit.getScheduler().runTaskLater(this, () -> {
            try {
                Bukkit.dispatchCommand(
                        Bukkit.getConsoleSender(),
                        "minecraft:gamerule minecraft:players_sleeping_percentage 1"
                );
            } catch (Exception ignored) {
            }
            ensureCpmRecommendedSafety();
        }, 40L);
        try {
            File paperGlobal = new File(getServer().getWorldContainer(), "config/paper-global.yml");
            if (paperGlobal.isFile()) {
                String content = java.nio.file.Files.readString(paperGlobal.toPath(), StandardCharsets.UTF_8);
                if (content.contains("disable-noteblock-updates: false")) {
                    getLogger().warning("paper-global.yml has block-updates.disable-noteblock-updates: false! "
                            + "Set it to true to prevent Millenaire custom NoteBlocks from reverting on neighbor updates.");
                }
            }
        } catch (Exception ignored) {
        }
        getLogger().info("GeminiVillageWand enabled (" + millBlocks.size() + " Millenaire blocks, "
                + millFoods.size() + " foods, " + millGear.size() + " gear items, " + protectedRegions.size() + " protected regions, "
                + shopBuildings.size() + " shop buildings, spawnRadius="
                + spawnProtectionRadius + ", antiCreeperBot=" + botUsername
                + ", autoOpLocal=" + autoOpLocalPlayers + ").");
    }

    @Override
    public void onDisable() {
        if (creeperRepelTask != null) {
            creeperRepelTask.cancel();
            creeperRepelTask = null;
        }
        if (shopRestockTask != null) {
            shopRestockTask.cancel();
            shopRestockTask = null;
        }
        if (pantheonManager != null) {
            pantheonManager.disable();
            pantheonManager = null;
        }
        for (PreviewState state : new ArrayList<>(activePreviews.values())) {
            clearPreviewState(state);
        }
        activePreviews.clear();
        activeOfferFoods.forEach((uid, offer) -> {
            Player target = Bukkit.getPlayer(uid);
            if (target != null) closeFoodOffer(target, offer);
        });
        for (BukkitTask t : activeEmoteTasks.values()) {
            if (t != null) t.cancel();
        }
        activeEmoteTasks.clear();
        for (TextDisplay td : activeEmoteDisplays.values()) {
            if (td != null && td.isValid()) td.remove();
        }
        activeEmoteDisplays.clear();
        activeEmoteIds.clear();
        activeOfferFoods.clear();
        claimOfferInFlight.clear();
        demolishModePlayers.clear();
        playerGuiLayouts.clear();
        playerGuiPages.clear();
        maidInteractCooldowns.clear();
        saveProtectedRegions(true);
        saveShopBuildings(true);
        saveMilestones(true);
        try {
            httpClient.close();
        } catch (Exception ignored) {
        }
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        String cmdName = command.getName().toLowerCase(Locale.ROOT);
        if ("millblock".equals(cmdName)) {
            return handleMillBlockCommand(sender, args);
        }
        if ("millfood".equals(cmdName)) {
            return handleMillFoodCommand(sender, args);
        }
        if ("millgear".equals(cmdName)) {
            return handleMillGearCommand(sender, args);
        }
        if ("millprotect".equals(cmdName)) {
            return handleMillProtectCommand(sender, args);
        }
        if ("millshop".equals(cmdName)) {
            return handleMillShopCommand(sender, args);
        }
        if ("millmarvel".equals(cmdName)) {
            return handleMillMarvelCommand(sender, args);
        }
        if ("millpantheon".equals(cmdName)) {
            return pantheonManager != null && pantheonManager.handleCommand(sender, args);
        }
        if ("geminicat_player_state".equals(cmdName)) {
            if (args.length != 1) return false;
            sender.sendMessage("[GC_PLAYER_STATE]" + playerState(args[0]));
            return true;
        }
        if ("geminicat_scan_chests".equals(cmdName)) {
            return handleGeminiCatScanChestsCommand(sender, args);
        }
        if ("geminicat_emote".equals(cmdName)) {
            return handleGeminiCatEmoteCommand(sender, args);
        }
        if ("geminicat_skin".equals(cmdName)) {
            return handleGeminiCatSkinCommand(sender, args);
        }
        if ("geminicat_hidearmor".equals(cmdName)) {
            return handleGeminiCatHideArmorCommand(sender, args);
        }
        if (!(sender instanceof Player player)) {
            sender.sendMessage("Only players can use /wand.");
            return true;
        }
        BlueprintSummary selected = args.length == 0 ? null : findBlueprint(args[0]);
        if (args.length > 0 && selected == null) {
            player.sendMessage("§c蓝图无效，请打开权杖菜单刷新目录。");
            return true;
        }
        clearPreview(player.getUniqueId());
        giveWandIfMissing(player, true);
        if (selected != null) {
            updateHeldWandBlueprint(player, selected);
            player.sendMessage("§a已选择「" + selected.name() + "」，右键地面预览，12秒内再次右键同一位置确认。");
        }
        return true;
    }

    // 背包已满或施工占手时只同步主手外观，真正的物品仍由 /millfood 发放一次。
    private void showOfferHand(Player target, ItemStack item) {
        for (Player viewer : target.getWorld().getPlayers()) {
            if (!viewer.equals(target)) viewer.sendEquipmentChange(target, EquipmentSlot.HAND, item);
        }
    }

    // 领取回调、Bot 主动关闭与自然超时可能乱序到达，只结束同一次捧食。
    private void closeFoodOffer(Player target, OfferFoodState offer) {
        UUID uid = target.getUniqueId();
        if (offer == null || !activeOfferFoods.remove(uid, offer)) return;
        if (offer.displayItem() != null && target.isOnline()) {
            showOfferHand(target, target.getInventory().getItemInMainHand());
        }
        if (!activeEmoteIds.remove(uid, "offer_food")) return;
        BukkitTask task = activeEmoteTasks.remove(uid);
        if (task != null) task.cancel();
        TextDisplay display = activeEmoteDisplays.remove(uid);
        if (display != null && display.isValid()) display.remove();
        if (target.isOnline()) {
            broadcastCpmGesture(target, "offer_food", false);
        }
    }

    private boolean handleGeminiCatEmoteCommand(CommandSender sender, String[] args) {
        if (args.length < 2) {
            return true;
        }
        Player target = Bukkit.getPlayerExact(args[0]);
        if (target == null || !target.isOnline()) {
            return true;
        }
        String emoteId = args[1].toLowerCase(Locale.ROOT).trim();
        OfferFoodState pending = activeOfferFoods.get(target.getUniqueId());
        if (args.length >= 3 && "0".equals(args[2])) {
            if ("offer_food".equals(emoteId)) {
                closeFoodOffer(target, pending);
            } else {
                UUID stopUid = target.getUniqueId();
                BukkitTask stopTask = activeEmoteTasks.remove(stopUid);
                if (stopTask != null) stopTask.cancel();
                TextDisplay stopDisplay = activeEmoteDisplays.remove(stopUid);
                if (stopDisplay != null && stopDisplay.isValid()) stopDisplay.remove();
                activeEmoteIds.remove(stopUid);
                broadcastCpmGesture(target, emoteId, false);
            }
            return true;
        }
        if (pending != null) {
            if (!"offer_food".equals(emoteId) && System.currentTimeMillis() <= pending.expiresAtMs()) return true;
            closeFoodOffer(target, pending);
        }
        int durationTicks = 55;
        String intendedRecipient = "";
        if (args.length >= 3) {
            try {
                durationTicks = Math.max(20, Math.min(260, Integer.parseInt(args[2])));
            } catch (NumberFormatException ignored) {
                durationTicks = 55;
                if ("offer_food".equals(emoteId) && args.length == 3) {
                    intendedRecipient = args[2].trim();
                }
            }
        }
        if ("offer_food".equals(emoteId) && args.length >= 4) {
            intendedRecipient = args[3].trim();
        }

        String bubbleText;
        Particle particle = null;
        int particleCount = 6;
        switch (emoteId) {
            case "happy" -> {
                bubbleText = "§d^ω^ §c♡";
                particle = Particle.HEART;
            }
            case "starry" -> {
                bubbleText = "§e★§dω§e★";
                particle = Particle.END_ROD;
                particleCount = 10;
            }
            case "shy" -> {
                bubbleText = "§d⁄(⁄ ⁄•⁄ω⁄•⁄ ⁄)⁄";
                particle = Particle.CHERRY_LEAVES;
                particleCount = 8;
            }
            case "sing" -> {
                bubbleText = "§b♪ §d~ §e♫";
                particle = Particle.NOTE;
                particleCount = 6;
            }
            case "question" -> {
                bubbleText = "§e§l?";
                particle = Particle.ENCHANT;
                particleCount = 6;
            }
            case "beg" -> {
                bubbleText = "§d✨ §f(=^･ω･^=) §d✨";
                particle = Particle.HEART;
                particleCount = 5;
            }
            case "offer" -> {
                bubbleText = "§6🎁 §e这个给你喵~";
                particle = Particle.END_ROD;
                particleCount = 8;
            }
            case "offer_food" -> {
                bubbleText = intendedRecipient.isEmpty()
                        ? "§6🍰 §d双手奉上~ 右键领取喵 ♡"
                        : ("§6🍰 §d双手奉上给 §e" + intendedRecipient + " §d~ 右键领取喵 ♡");
                particle = Particle.HEART;
                particleCount = 10;
            }
            case "clean_ears" -> {
                bubbleText = "§d(=^･ω･^=)";
                particle = Particle.CHERRY_LEAVES;
                particleCount = 4;
            }
            case "cry" -> {
                bubbleText = "§bT_T";
                particle = Particle.SPLASH;
                particleCount = 10;
            }
            case "angry" -> {
                bubbleText = "§c💢";
                particle = Particle.ANGRY_VILLAGER;
                particleCount = 6;
            }
            case "illness" -> {
                bubbleText = "§7💫";
                particle = Particle.SMOKE;
                particleCount = 8;
            }
            case "sleepy" -> {
                bubbleText = "§bZzz...";
                particle = Particle.CAMPFIRE_COSY_SMOKE;
                particleCount = 4;
            }
            case "fed_happy" -> {
                bubbleText = "§d(´▽`ʃ♡ƪ) §e好好吃喵~";
                particle = Particle.HEART;
                particleCount = 10;
            }
            case "request_pet" -> {
                bubbleText = "§d(=^･ω･^=) §f求摸头喵~";
                particle = Particle.HEART;
                particleCount = 6;
            }
            case "request_hug" -> {
                bubbleText = "§d(つ≧▽≦)つ §f抱抱喵~";
                particle = Particle.HEART;
                particleCount = 8;
            }
            case "complain" -> {
                bubbleText = "§e(｡•ˇ‸ˇ•｡) §f哼喵~";
                particle = Particle.SMOKE;
                particleCount = 5;
            }
            case "peek" -> {
                bubbleText = "§b|ω･`) §d偷看~";
                particle = Particle.CHERRY_LEAVES;
                particleCount = 5;
            }
            default -> {
                bubbleText = "§d^ω^";
                particle = Particle.HEART;
            }
        }

        UUID uid = target.getUniqueId();
        BukkitTask prevTask = activeEmoteTasks.remove(uid);
        if (prevTask != null) {
            prevTask.cancel();
        }
        TextDisplay prevDisplay = activeEmoteDisplays.remove(uid);
        if (prevDisplay != null && prevDisplay.isValid()) {
            prevDisplay.remove();
        }
        activeEmoteIds.put(uid, emoteId);
        MillFoodDef dish = args.length >= 5 ? millFoodsById.get(args[4].toLowerCase(Locale.ROOT)) : null;
        final OfferFoodState offerState = "offer_food".equals(emoteId)
                ? new OfferFoodState(System.currentTimeMillis() + durationTicks * 50L, intendedRecipient,
                    new AtomicBoolean(false), dish == null ? null : createMillFoodItem(dish, 1))
                : null;
        if (offerState != null) {
            activeOfferFoods.put(uid, offerState);
            if (offerState.displayItem() != null) showOfferHand(target, offerState.displayItem());
        } else {
            activeOfferFoods.remove(uid);
        }

        Location spawnLoc = target.getLocation().add(0.0, 2.35, 0.0);
        TextDisplay display = target.getWorld().spawn(spawnLoc, TextDisplay.class, td -> {
            td.setText(bubbleText);
            td.setBillboard(Display.Billboard.CENTER);
            td.setSeeThrough(false);
            td.setShadowed(true);
            td.setBackgroundColor(Color.fromARGB(135, 36, 30, 68));
            td.setPersistent(false);
        });
        activeEmoteDisplays.put(uid, display);

        if (particle != null) {
            target.getWorld().spawnParticle(
                    particle,
                    target.getLocation().add(0.0, 1.85, 0.0),
                    particleCount,
                    0.45, 0.35, 0.45, 0.02
            );
        }

        // 直接通过 CPM NetHandler 广播 ReceiveEventS2C("gesture", [0, gid]) 给所有附近装有 CPM 客户端的玩家
        // （无头 Mineflayer Bot 没有 CPM 客户端，不会回复 GestureC2S，/cpm animate 单独发给 Bot 本身不会广播给主人）
        broadcastCpmGesture(target, emoteId, true);

        final int maxSteps = Math.max(1, durationTicks / 2);
        final BukkitTask[] taskRef = new BukkitTask[1];
        BukkitTask followTask = new BukkitRunnable() {
            int step = 0;

            @Override
            public void run() {
                step++;
                if (!target.isOnline() || !display.isValid() || step >= maxSteps) {
                    if (offerState != null) {
                        closeFoodOffer(target, offerState);
                        cancel();
                        return;
                    }
                    if (display.isValid()) {
                        display.remove();
                    }
                    activeEmoteDisplays.remove(uid, display);
                    if (taskRef[0] != null) {
                        activeEmoteTasks.remove(uid, taskRef[0]);
                    }
                    activeEmoteIds.remove(uid, emoteId);
                    if (target.isOnline()) {
                        broadcastCpmGesture(target, emoteId, false);
                    }
                    cancel();
                    return;
                }
                if (offerState != null && offerState.displayItem() != null && step % 4 == 0) {
                    showOfferHand(target, offerState.displayItem());
                }
                if ("offer_food".equals(emoteId) && step > 0 && step % 22 == 0 && step < maxSteps - 4) {
                    // offer_food 已在 .b64 中启用原生 LOOPING 标志，此处仅补发爱心粒子，避免中途重置动画帧
                    target.getWorld().spawnParticle(
                            Particle.HEART,
                            target.getLocation().add(0.0, 1.85, 0.0),
                            3,
                            0.35, 0.25, 0.35, 0.02
                    );
                }
                double bob = Math.sin(step * 0.35) * 0.06;
                display.teleport(target.getLocation().add(0.0, 2.35 + bob, 0.0));
            }
        }.runTaskTimer(this, 2L, 2L);
        taskRef[0] = followTask;
        activeEmoteTasks.put(uid, followTask);
        return true;
    }

    private org.bukkit.plugin.Plugin findCpmPlugin() {
        org.bukkit.plugin.Plugin direct = Bukkit.getPluginManager().getPlugin("CustomizablePlayerModels");
        if (direct != null && direct.isEnabled()) {
            return direct;
        }
        for (org.bukkit.plugin.Plugin p : Bukkit.getPluginManager().getPlugins()) {
            if (p == null || !p.isEnabled()) continue;
            String pn = p.getName().toLowerCase(Locale.ROOT);
            if (pn.contains("customplayermodels") || pn.contains("customizableplayermodels") || pn.equals("cpm")) {
                return p;
            }
        }
        return null;
    }

    private void ensureCpmRecommendedSafety() {
        org.bukkit.plugin.Plugin cpm = findCpmPlugin();
        if (cpm == null) return;
        try {
            Bukkit.dispatchCommand(Bukkit.getConsoleSender(), "cpm safety recommend true");
        } catch (Exception ignored) {
            // ignore if CPM command unavailable
        }
    }

    private String loadBundledCpmSkinBase64(String variant) {
        String source = switch (variant) {
            case "winter_cloak" -> "gemini_cat_winter_cloak.b64";
            case "starry_dress" -> "gemini_cat_starry_dress.b64";
            default -> "gemini_cat_model.b64";
        };
        String alias = variant + ".b64";
        for (String fileName : List.of(alias, source)) {
            String data = readCpmSkin(fileName, true);
            if (data != null) return data;
        }
        String bundled = readCpmSkin(alias, false);
        return bundled != null ? bundled : readCpmSkin(source, false);
    }

    private String readCpmSkin(String fileName, boolean external) {
        if (external) {
            File overrideFile = new File(new File(getDataFolder(), "cpm_skins"), fileName);
            if (!overrideFile.isFile()) return null;
            try {
                String txt = Files.readString(overrideFile.toPath(), StandardCharsets.UTF_8).trim();
                if (!txt.isEmpty()) return txt;
            } catch (java.io.IOException ignored) {
            }
            return null;
        }
        try (InputStream in = getResource("cpm_skins/" + fileName)) {
            if (in == null) return null;
            String txt = new String(in.readAllBytes(), StandardCharsets.UTF_8).trim();
            return txt.isEmpty() ? null : txt;
        } catch (java.io.IOException e) {
            getLogger().warning("Failed to load bundled CPM skin " + fileName + ": " + e.getMessage());
            return null;
        }
    }

    private boolean applyCpmSkinViaReflection(Player target, String base64, boolean forced, boolean save) {
        org.bukkit.plugin.Plugin cpm = findCpmPlugin();
        if (cpm == null) {
            return false;
        }
        try {
            java.lang.reflect.Field netField = cpm.getClass().getDeclaredField("net");
            netField.setAccessible(true);
            Object network = netField.get(cpm);
            if (network == null) return false;

            java.lang.reflect.Field handlerField = network.getClass().getField("netHandler");
            Object netHandler = handlerField.get(network);
            if (netHandler == null) return false;

            java.lang.reflect.Method setSkinMethod = null;
            for (java.lang.reflect.Method m : netHandler.getClass().getMethods()) {
                if (!"setSkin".equals(m.getName())) continue;
                Class<?>[] pt = m.getParameterTypes();
                if (pt.length == 4 && pt[0].isAssignableFrom(target.getClass()) && pt[1] == String.class && pt[2] == boolean.class && pt[3] == boolean.class) {
                    setSkinMethod = m;
                    break;
                }
            }
            if (setSkinMethod == null) return false;

            setSkinMethod.invoke(netHandler, target, base64, forced, save);
            return true;
        } catch (Exception e) {
            getLogger().warning("CPM reflection setSkin failed: " + e.getMessage());
            return false;
        }
    }

    /**
     * 服务端直接向所有追踪 target 的 CPM 客户端广播 ReceiveEventS2C("gesture", [0, gid])，
     * 并同步更新 target 对应的 PlayerData.gestureData（支持后进入视野的玩家立即看到当前动作）。
     * 解决无头 Mineflayer Bot 无 Fabric CPM 客户端、无法响应 ServerAnimationS2C 并回发 GestureC2S 的问题。
     */
    private void broadcastCpmGesture(Player target, String emoteId, boolean active) {
        if (target == null || !target.isOnline()) {
            return;
        }
        if (broadcastCpmGestureViaReflection(target, emoteId, active)) {
            return;
        }
        if (Bukkit.getPluginCommand("cpm") != null || findCpmPlugin() != null) {
            try {
                Bukkit.dispatchCommand(
                        Bukkit.getConsoleSender(),
                        "cpm animate " + target.getName() + " " + emoteId + (active ? " 1" : " 0")
                );
            } catch (Exception ignored) {
            }
        }
    }

    private boolean broadcastCpmGestureViaReflection(Player target, String emoteId, boolean active) {
        org.bukkit.plugin.Plugin cpm = findCpmPlugin();
        if (cpm == null) {
            return false;
        }
        Integer gidObj = emoteId == null ? null : CPM_GESTURE_IDS.get(emoteId);
        if (active && gidObj == null) {
            return false;
        }
        byte[] gestureData = new byte[]{0, active ? gidObj.byteValue() : 0};
        try {
            java.lang.reflect.Field netField = cpm.getClass().getDeclaredField("net");
            netField.setAccessible(true);
            Object network = netField.get(cpm);
            if (network == null) return false;

            java.lang.reflect.Field handlerField = network.getClass().getField("netHandler");
            Object netHandler = handlerField.get(network);
            if (netHandler == null) return false;

            ClassLoader cpmCl = cpm.getClass().getClassLoader();
            Class<?> serverNetHClass = Class.forName("com.tom.cpm.shared.network.NetH$ServerNetH", true, cpmCl);
            Class<?> nbtClass = Class.forName("com.tom.cpl.nbt.NBTTagCompound", true, cpmCl);
            Class<?> receiveEventClass = Class.forName("com.tom.cpm.shared.network.packet.ReceiveEventS2C", true, cpmCl);
            Class<?> iPacketClass = Class.forName("com.tom.cpm.shared.network.IPacket", true, cpmCl);

            Object netH = netHandler.getClass().getMethod("getSNetH", Object.class).invoke(netHandler, target);
            if (netH != null) {
                Object playerData = serverNetHClass.getMethod("cpm$getEncodedModelData").invoke(netH);
                if (playerData != null) {
                    java.lang.reflect.Field gdField = playerData.getClass().getField("gestureData");
                    gdField.set(playerData, gestureData);
                }
            }

            Object tag = nbtClass.getConstructor().newInstance();
            nbtClass.getMethod("setByteArray", String.class, byte[].class).invoke(tag, "gesture", gestureData);

            int entityId = ((Number) netHandler.getClass().getMethod("getPlayerId", Object.class).invoke(netHandler, target)).intValue();
            Object packet = receiveEventClass.getConstructor(int.class, nbtClass).newInstance(entityId, tag);
            netHandler.getClass().getMethod("sendPacketToTracking", Object.class, iPacketClass).invoke(netHandler, target, packet);
            return true;
        } catch (Exception e) {
            if (!cpmGestureBroadcastWarned) {
                cpmGestureBroadcastWarned = true;
                getLogger().warning("CPM reflection gesture broadcast failed (falling back to /cpm animate): " + e.getMessage());
            }
            return false;
        }
    }

    private boolean handleGeminiCatHideArmorCommand(CommandSender sender, String[] args) {
        if (args.length >= 1) {
            String flag = args[0].trim().toLowerCase(Locale.ROOT);
            if ("on".equals(flag) || "true".equals(flag) || "hide".equals(flag)) {
                hideBotArmor = true;
                saveProtectedRegions();
            } else if ("off".equals(flag) || "false".equals(flag) || "show".equals(flag)) {
                hideBotArmor = false;
                saveProtectedRegions();
            } else {
                sender.sendMessage("§e用法: /geminicat_hidearmor <on|off>");
                return true;
            }
        }
        Player botPlayer = findOnlineBotPlayer();
        if (botPlayer != null && botPlayer.isOnline()) {
            syncBotHiddenArmor(botPlayer, true);
        }
        sender.sendMessage("§d[GeminiCat] 猫猫护甲外观隐藏状态: " + (hideBotArmor ? "§a已隐藏（保留全部真实护甲属性）" : "§e已显示"));
        return true;
    }

    private boolean isVisibleBotArmor(ItemStack item, boolean allowElytra) {
        if (item == null || item.getType().isAir()) {
            return false;
        }
        return allowElytra && item.getType() == Material.ELYTRA;
    }

    private boolean hasNonElytraArmor(Player botPlayer) {
        ItemStack head = botPlayer.getInventory().getHelmet();
        if (head != null && !head.getType().isAir() && !isVisibleBotArmor(head, false)) {
            return true;
        }
        ItemStack chest = botPlayer.getInventory().getChestplate();
        if (chest != null && !chest.getType().isAir() && !isVisibleBotArmor(chest, true)) {
            return true;
        }
        ItemStack legs = botPlayer.getInventory().getLeggings();
        if (legs != null && !legs.getType().isAir() && !isVisibleBotArmor(legs, false)) {
            return true;
        }
        ItemStack feet = botPlayer.getInventory().getBoots();
        return feet != null && !feet.getType().isAir() && !isVisibleBotArmor(feet, false);
    }

    /**
     * 对其他在线玩家强制隐藏 GeminiCat 的全部护甲外观渲染（包括原版与千年村庄护甲，保留全部真实护甲防御与附魔；仅飞行鞘翅保留可见）。
     * 使用 Paper 原生 Player#sendEquipmentChange，无需 ProtocolLib。
     */
    private void syncBotHiddenArmor(Player botPlayer, boolean forceRestoreWhenOff) {
        if (botPlayer == null || !botPlayer.isOnline() || botPlayer.isDead()) {
            return;
        }
        if (!hideBotArmor && !forceRestoreWhenOff) {
            return;
        }
        boolean hasHiddenArmor = hasNonElytraArmor(botPlayer);
        if (hideBotArmor && !forceRestoreWhenOff && !hasHiddenArmor && !botArmorWasHidden) {
            return;
        }
        ItemStack air = new ItemStack(Material.AIR);
        Map<EquipmentSlot, ItemStack> packetMap = new EnumMap<>(EquipmentSlot.class);

        ItemStack head = botPlayer.getInventory().getHelmet();
        ItemStack chest = botPlayer.getInventory().getChestplate();
        ItemStack legs = botPlayer.getInventory().getLeggings();
        ItemStack feet = botPlayer.getInventory().getBoots();
        if (hideBotArmor) {
            packetMap.put(EquipmentSlot.HEAD, isVisibleBotArmor(head, false) ? head : air);
            packetMap.put(EquipmentSlot.CHEST, isVisibleBotArmor(chest, true) ? chest : air);
            packetMap.put(EquipmentSlot.LEGS, isVisibleBotArmor(legs, false) ? legs : air);
            packetMap.put(EquipmentSlot.FEET, isVisibleBotArmor(feet, false) ? feet : air);
        } else {
            packetMap.put(EquipmentSlot.HEAD, head != null ? head : air);
            packetMap.put(EquipmentSlot.CHEST, chest != null ? chest : air);
            packetMap.put(EquipmentSlot.LEGS, legs != null ? legs : air);
            packetMap.put(EquipmentSlot.FEET, feet != null ? feet : air);
        }

        for (Player viewer : botPlayer.getTrackedBy()) {
            if (!viewer.isOnline() || viewer.getUniqueId().equals(botPlayer.getUniqueId())) {
                continue;
            }
            try {
                viewer.sendEquipmentChange(botPlayer, packetMap);
            } catch (Exception ignored) {
            }
        }
        botArmorWasHidden = hideBotArmor && hasHiddenArmor;
    }

    private boolean handleGeminiCatSkinCommand(CommandSender sender, String[] args) {
        if (args.length < 2) {
            sender.sendMessage("Usage: /geminicat_skin <player> <kimono|starry_dress|winter_cloak|vanilla>");
            return true;
        }
        Player target = Bukkit.getPlayerExact(args[0]);
        if (target == null || !target.isOnline()) {
            sender.sendMessage("Target player not online: " + args[0]);
            return true;
        }
        String variant = args[1].toLowerCase(Locale.ROOT).trim();
        if (!"kimono".equals(variant) && !"starry_dress".equals(variant) && !"winter_cloak".equals(variant) && !"vanilla".equals(variant)) {
            sender.sendMessage("Unknown skin variant: " + variant);
            return true;
        }

        if ("vanilla".equals(variant)) {
            boolean ok = applyCpmSkinViaReflection(target, null, false, true);
            if (!ok) {
                try {
                    if (findCpmPlugin() != null) {
                        ok = Bukkit.dispatchCommand(Bukkit.getConsoleSender(), "cpm setskin -r " + target.getName());
                    }
                } catch (Exception ignored) {
                }
            }
            if (ok) {
                getLogger().info("Reset CPM 3D skin to vanilla 2D for " + target.getName());
                sender.sendMessage("[GeminiSkin] OK: reset " + target.getName() + " to vanilla");
            } else {
                getLogger().warning("Could not reset CPM 3D skin to vanilla for " + target.getName());
                sender.sendMessage("[GeminiSkin] FAILED: could not reset " + target.getName() + " to vanilla");
            }
            return true;
        }

        String b64 = loadBundledCpmSkinBase64(variant);
        if (b64 == null) {
            getLogger().warning("Missing bundled CPM Base64 skin for variant: " + variant);
            sender.sendMessage("[GeminiSkin] FAILED: missing bundled skin data for " + variant);
            return true;
        }

        boolean ok = applyCpmSkinViaReflection(target, b64, true, true);
        if (ok) {
            getLogger().info("Applied CPM 3D skin '" + variant + "' to " + target.getName() + " (" + b64.length() + " b64 chars).");
            sender.sendMessage("[GeminiSkin] OK: applied " + variant + " to " + target.getName());
        } else {
            getLogger().warning("CPM plugin unavailable or reflection failed for variant '" + variant + "'.");
            sender.sendMessage("[GeminiSkin] FAILED: CPM unavailable for " + variant);
        }
        return true;
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onBlockPhysics(BlockPhysicsEvent event) {
        if (isMillenaireCustomBlock(event.getBlock())) {
            event.setCancelled(true);
        }
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onMillBlockBreak(BlockBreakEvent event) {
        Block broken = event.getBlock();
        if (isMillenaireCustomBlock(broken) && broken.getBlockData() instanceof NoteBlock nb) {
            String stateKey = nb.getInstrument().name() + ":" + nb.getNote().getId();
            MillBlockDef def = millBlocksByStateKey.get(stateKey);
            if (def != null) {
                event.setDropItems(false);
                Player breaker = event.getPlayer();
                if (breaker == null || breaker.getGameMode() != GameMode.CREATIVE) {
                    broken.getWorld().dropItemNaturally(broken.getLocation().add(0.5, 0.5, 0.5), createMillBlockItem(def, 1));
                }
            }
        }
        // Snapshot vertical Millenaire custom block neighbors before removal so Paper NoteBlock#updateShape cannot corrupt them.
        List<Map.Entry<Block, BlockData>> savedNeighbors = null;
        for (BlockFace face : new BlockFace[] { BlockFace.UP, BlockFace.DOWN }) {
            Block neighbor = broken.getRelative(face);
            if (isMillenaireCustomBlock(neighbor)) {
                if (savedNeighbors == null) {
                    savedNeighbors = new ArrayList<>(2);
                }
                savedNeighbors.add(Map.entry(neighbor, neighbor.getBlockData().clone()));
            }
        }
        if (savedNeighbors != null) {
            final List<Map.Entry<Block, BlockData>> toRestore = savedNeighbors;
            Bukkit.getScheduler().runTask(this, () -> {
                for (Map.Entry<Block, BlockData> entry : toRestore) {
                    Block nb = entry.getKey();
                    if (nb.getType() == Material.NOTE_BLOCK && !nb.getBlockData().equals(entry.getValue())) {
                        nb.setBlockData(entry.getValue(), false);
                    }
                }
            });
        }
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onNotePlay(NotePlayEvent event) {
        if (isMillenaireCustomBlock(event.getBlock())) {
            event.setCancelled(true);
        }
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onEntityExplode(EntityExplodeEvent event) {
        if (event.blockList().isEmpty()) {
            return;
        }
        event.blockList().removeIf(this::isBlockProtectedFromExplosion);
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onBlockExplode(BlockExplodeEvent event) {
        if (event.blockList().isEmpty()) {
            return;
        }
        event.blockList().removeIf(this::isBlockProtectedFromExplosion);
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onEntityChangeBlock(EntityChangeBlockEvent event) {
        if ((event.getEntity() instanceof Wither || event.getEntity() instanceof Enderman)
                && isBlockProtectedFromExplosion(event.getBlock())) {
            event.setCancelled(true);
        }
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onBlockBurn(BlockBurnEvent event) {
        if (isBlockProtectedFromExplosion(event.getBlock())) {
            event.setCancelled(true);
        }
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onEntityTargetLivingEntity(EntityTargetLivingEntityEvent event) {
        if (!(event.getEntity() instanceof Creeper creeper)) {
            return;
        }
        if (event.getTarget() != null && isGeminiCatBot(event.getTarget())) {
            event.setCancelled(true);
            defuseCreeper(creeper);
        }
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onBlockPlace(BlockPlaceEvent event) {
        Block placed = event.getBlockPlaced();
        // 保护相邻千年村庄自定义方块（含被依附方块与上下邻块），防止插火把或盖相邻方块时被 NoteBlock#updateShape 改坏外观
        List<Map.Entry<Block, BlockData>> savedNeighbors = null;
        Block against = event.getBlockAgainst();
        Block[] toCheck = new Block[] {
                placed.getRelative(BlockFace.UP),
                placed.getRelative(BlockFace.DOWN),
                against
        };
        for (Block neighbor : toCheck) {
            if (neighbor == null || neighbor.equals(placed) || !isMillenaireCustomBlock(neighbor)) {
                continue;
            }
            if (savedNeighbors == null) {
                savedNeighbors = new ArrayList<>(3);
            }
            boolean alreadySaved = false;
            for (Map.Entry<Block, BlockData> entry : savedNeighbors) {
                if (entry.getKey().equals(neighbor)) {
                    alreadySaved = true;
                    break;
                }
            }
            if (!alreadySaved) {
                savedNeighbors.add(Map.entry(neighbor, neighbor.getBlockData().clone()));
            }
        }
        if (savedNeighbors != null) {
            final List<Map.Entry<Block, BlockData>> toRestore = savedNeighbors;
            Bukkit.getScheduler().runTask(this, () -> {
                for (Map.Entry<Block, BlockData> entry : toRestore) {
                    Block nb = entry.getKey();
                    if (nb.getType() == Material.NOTE_BLOCK && !nb.getBlockData().equals(entry.getValue())) {
                        nb.setBlockData(entry.getValue(), false);
                    }
                }
            });
        }

        ItemStack item = event.getItemInHand();
        if (item == null || !item.hasItemMeta()) {
            return;
        }
        ItemMeta meta = item.getItemMeta();
        if (meta == null) {
            return;
        }
        String spec = meta.getPersistentDataContainer().get(millBlockSpecKey, PersistentDataType.STRING);
        if (spec == null || spec.isBlank()) {
            return;
        }
        String[] parts = spec.split(",", 2);
        if (parts.length != 2) {
            return;
        }
        try {
            Instrument instrument = Instrument.valueOf(parts[0].trim().toUpperCase(Locale.ROOT));
            int noteVal = Math.max(0, Math.min(24, Integer.parseInt(parts[1].trim())));
            NoteBlock nb = (NoteBlock) Material.NOTE_BLOCK.createBlockData();
            nb.setInstrument(instrument);
            nb.setNote(new Note(noteVal));
            nb.setPowered(true);
            placed.setBlockData(nb, false);
        } catch (Exception ex) {
            getLogger().warning("Failed to apply mill_block_spec '" + spec + "': " + ex.getMessage());
        }
    }

    @EventHandler(ignoreCancelled = true)
    public void onPlayerItemConsume(PlayerItemConsumeEvent event) {
        ItemStack item = event.getItem();
        if (item == null || !item.hasItemMeta()) {
            return;
        }
        ItemMeta meta = item.getItemMeta();
        if (meta == null) {
            return;
        }
        String foodId = meta.getPersistentDataContainer().get(millFoodKey, PersistentDataType.STRING);
        if (foodId == null || foodId.isBlank()) {
            return;
        }
        MillFoodDef def = millFoodsById.get(foodId.toLowerCase(Locale.ROOT));
        if (def == null) {
            return;
        }
        Player player = event.getPlayer();
        for (FoodEffectDef eff : def.effects) {
            PotionEffectType type = resolvePotionEffectType(eff.type);
            if (type != null) {
                player.addPotionEffect(new PotionEffect(type, eff.durationTicks, eff.amplifier));
            }
        }
        int remainingUses = def.maxUses;
        Integer storedUses = meta.getPersistentDataContainer().get(millFoodUsesKey, PersistentDataType.INTEGER);
        if (storedUses != null && storedUses > 0) {
            remainingUses = storedUses;
        }
        if (def.maxUses > 1 && remainingUses > 1) {
            // Cancel vanilla consume and update the hand slot in-place so client-side
            // auto-refill/IPN mods never see an empty slot transition or tool durability bar.
            event.setCancelled(true);
            int newFoodLevel = Math.min(20, player.getFoodLevel() + def.nutrition);
            player.setFoodLevel(newFoodLevel);
            player.setSaturation(Math.min((float) newFoodLevel, player.getSaturation() + def.saturation));
            int displayUses = remainingUses;
            if (player.getGameMode() != GameMode.CREATIVE) {
                int nextUses = remainingUses - 1;
                displayUses = nextUses;
                ItemStack updated = item.clone();
                updated.setAmount(1);
                ItemMeta updatedMeta = updated.getItemMeta();
                if (updatedMeta != null) {
                    updatedMeta.getPersistentDataContainer().set(millFoodUsesKey, PersistentDataType.INTEGER, nextUses);
                    if (updatedMeta instanceof Damageable dmg && (dmg.hasMaxDamage() || dmg.hasDamage())) {
                        dmg.setDamage(0);
                        dmg.setMaxDamage(null);
                    }
                    updatedMeta.setLore(buildMillFoodLore(def, nextUses));
                    updated.setItemMeta(updatedMeta);
                }
                if (item.getAmount() > 1) {
                    ItemStack rest = item.clone();
                    rest.setAmount(item.getAmount() - 1);
                    if (event.getHand() == EquipmentSlot.OFF_HAND) {
                        player.getInventory().setItemInOffHand(rest);
                    } else {
                        player.getInventory().setItemInMainHand(rest);
                    }
                    giveItemOrDrop(player, updated);
                } else {
                    if (event.getHand() == EquipmentSlot.OFF_HAND) {
                        player.getInventory().setItemInOffHand(updated);
                    } else {
                        player.getInventory().setItemInMainHand(updated);
                    }
                }
            }
            player.playSound(player.getLocation(), Sound.ENTITY_GENERIC_EAT, 0.7f, 1.15f);
            if (def.alcoholic) {
                player.sendActionBar("§d🍺 浅酌一口「" + def.zhName + "」，微醺上头～ §7(剩余 " + displayUses + "/" + def.maxUses + " 份)");
            } else {
                player.sendActionBar("§6🍽 享用了「" + def.zhName + "」 §7(剩余 " + displayUses + "/" + def.maxUses + " 份)");
            }
        } else {
            player.playSound(player.getLocation(), Sound.ENTITY_PLAYER_LEVELUP, 0.5f, 1.4f);
            if (def.alcoholic) {
                player.sendActionBar("§d🍺 干了这杯「" + def.zhName + "」，微醺飘飘然～");
            } else {
                player.sendActionBar("§6🍽 享用了猫猫准备的「" + def.zhName + "」，浑身暖洋洋充满干劲！");
            }
        }
    }

    @EventHandler(ignoreCancelled = true)
    public void onPlayerInteractEntity(PlayerInteractEntityEvent event) {
        if (event.getHand() != EquipmentSlot.HAND) {
            return;
        }
        if (!(event.getRightClicked() instanceof Player targetBot) || !isGeminiCatBot(targetBot)) {
            return;
        }
        Player player = event.getPlayer();
        if (player.getUniqueId().equals(targetBot.getUniqueId())) {
            return;
        }
        if (targetBot.isDead() || targetBot.getHealth() <= 0.0) {
            return;
        }

        long now = System.currentTimeMillis();
        final UUID botUid = targetBot.getUniqueId();
        final UUID playerUid = player.getUniqueId();
        final String playerName = player.getName();
        final String botName = targetBot.getName();
        OfferFoodState offer = activeOfferFoods.get(botUid);
        if (offer != null && now > offer.expiresAtMs()) {
            closeFoodOffer(targetBot, offer);
            offer = null;
        }
        if (offer != null && now <= offer.expiresAtMs() && !player.isSneaking()) {
            event.setCancelled(true);
            String reservedFor = offer.intendedRecipient();
            if (reservedFor != null && !reservedFor.isEmpty() && !reservedFor.equalsIgnoreCase(playerName)) {
                player.playSound(player.getLocation(), Sound.ENTITY_VILLAGER_NO, 0.7f, 1.0f);
                player.sendActionBar("§c✖ 这份美食是给 §e" + reservedFor + " §c准备的，不能代领哦~");
                player.sendMessage("§6[投喂领取] §c领取失败：这份美食是专门给 §e" + reservedFor + " §c准备的，请等待对方领取。");
                return;
            }
            if (offer.claimed().get() || !claimOfferInFlight.add(botUid)) {
                player.sendActionBar("§e⌛ 这份美食正在领取或已被领走啦~");
                return;
            }
            if (!offer.claimed().compareAndSet(false, true)) {
                claimOfferInFlight.remove(botUid);
                player.sendActionBar("§e⌛ 这份美食已经被领走啦~");
                return;
            }
            maidInteractCooldowns.put(playerUid, now);
            claimOfferFromBotAsync(playerUid, playerName, botUid, botName, offer);
            return;
        }

        ItemStack handItem = player.getInventory().getItemInMainHand();
        long lastAt = maidInteractCooldowns.getOrDefault(player.getUniqueId(), 0L);

        // 1. 空手潜行右键摸头互动（4秒冷却）
        if (handItem == null || handItem.getType() == Material.AIR) {
            if (!player.isSneaking() || now - lastAt < 4000L) {
                return;
            }
            maidInteractCooldowns.put(player.getUniqueId(), now);
            event.setCancelled(true);
            Location botLoc = targetBot.getLocation();
            targetBot.getWorld().spawnParticle(Particle.HEART, botLoc.clone().add(0.0, 2.0, 0.0), 6, 0.4, 0.25, 0.4, 0.02);
            targetBot.getWorld().spawnParticle(Particle.CHERRY_LEAVES, botLoc.clone().add(0.0, 1.8, 0.0), 8, 0.45, 0.3, 0.45, 0.02);
            targetBot.getWorld().playSound(botLoc, Sound.ENTITY_CAT_PURREOW, 0.7f, 1.25f);
            player.sendActionBar("§d🐾 轻轻摸了摸 " + targetBot.getName() + " 的猫猫头~");
            notifyBotMaidInteraction("pet", player.getName(), "", false);
            return;
        }

        // 2. 手持任意食物（千年美食/饮品或原版食物）直接右键喂食 Bot（1.2秒冷却）
        ItemMeta meta = handItem.hasItemMeta() ? handItem.getItemMeta() : null;
        String millFoodId = meta != null
                ? meta.getPersistentDataContainer().get(millFoodKey, PersistentDataType.STRING)
                : null;
        MillFoodDef millDef = (millFoodId != null && !millFoodId.isBlank())
                ? millFoodsById.get(millFoodId.toLowerCase(Locale.ROOT))
                : null;

        if (millDef == null && !handItem.getType().isEdible()) {
            return;
        }
        if (now - lastAt < 1200L) {
            event.setCancelled(true);
            return;
        }
        maidInteractCooldowns.put(player.getUniqueId(), now);
        event.setCancelled(true);

        AttributeInstance maxHealthAttr = targetBot.getAttribute(Attribute.MAX_HEALTH);
        double maxHealth = maxHealthAttr != null ? maxHealthAttr.getValue() : 20.0;
        String displayFoodName;
        boolean alcoholic = false;
        if (millDef != null) {
            displayFoodName = millDef.zhName;
            alcoholic = millDef.alcoholic;
            for (FoodEffectDef eff : millDef.effects) {
                PotionEffectType effType = resolvePotionEffectType(eff.type);
                if (effType != null) {
                    targetBot.addPotionEffect(new PotionEffect(effType, eff.durationTicks, eff.amplifier));
                }
            }
            targetBot.setHealth(Math.min(maxHealth, targetBot.getHealth() + Math.max(2.0, millDef.nutrition * 0.5)));
            targetBot.setFoodLevel(Math.min(20, targetBot.getFoodLevel() + millDef.nutrition));
            targetBot.setSaturation(Math.min(20.0f, targetBot.getSaturation() + millDef.saturation * 0.5f));

            if (player.getGameMode() != GameMode.CREATIVE) {
                int remainingUses = millDef.maxUses;
                Integer storedUses = meta.getPersistentDataContainer().get(millFoodUsesKey, PersistentDataType.INTEGER);
                if (storedUses != null && storedUses > 0) {
                    remainingUses = storedUses;
                }
                if (millDef.maxUses > 1 && remainingUses > 1) {
                    int nextUses = remainingUses - 1;
                    ItemStack updated = handItem.clone();
                    updated.setAmount(1);
                    ItemMeta uMeta = updated.getItemMeta();
                    if (uMeta != null) {
                        uMeta.getPersistentDataContainer().set(millFoodUsesKey, PersistentDataType.INTEGER, nextUses);
                        if (uMeta instanceof Damageable dmg && (dmg.hasMaxDamage() || dmg.hasDamage())) {
                            dmg.setDamage(0);
                            dmg.setMaxDamage(null);
                        }
                        uMeta.setLore(buildMillFoodLore(millDef, nextUses));
                        updated.setItemMeta(uMeta);
                    }
                    if (handItem.getAmount() > 1) {
                        handItem.setAmount(handItem.getAmount() - 1);
                        player.getInventory().setItemInMainHand(handItem);
                        giveItemOrDrop(player, updated);
                    } else {
                        player.getInventory().setItemInMainHand(updated);
                    }
                } else if (handItem.getAmount() > 1) {
                    handItem.setAmount(handItem.getAmount() - 1);
                    player.getInventory().setItemInMainHand(handItem);
                } else {
                    player.getInventory().setItemInMainHand(new ItemStack(Material.AIR));
                }
            }
        } else {
            displayFoodName = (meta != null && meta.hasDisplayName())
                    ? meta.getDisplayName()
                    : handItem.getType().name().toLowerCase(Locale.ROOT).replace('_', ' ');
            targetBot.setHealth(Math.min(maxHealth, targetBot.getHealth() + 3.0));
            targetBot.setFoodLevel(Math.min(20, targetBot.getFoodLevel() + 4));
            targetBot.setSaturation(Math.min(20.0f, targetBot.getSaturation() + 3.0f));
            if (player.getGameMode() != GameMode.CREATIVE) {
                if (handItem.getAmount() > 1) {
                    handItem.setAmount(handItem.getAmount() - 1);
                    player.getInventory().setItemInMainHand(handItem);
                } else {
                    player.getInventory().setItemInMainHand(new ItemStack(Material.AIR));
                }
            }
        }

        Location botLoc = targetBot.getLocation();
        targetBot.getWorld().playSound(botLoc, Sound.ENTITY_GENERIC_EAT, 0.8f, 1.15f);
        targetBot.getWorld().playSound(botLoc, Sound.ENTITY_CAT_PURR, 0.6f, 1.3f);
        targetBot.getWorld().spawnParticle(Particle.HEART, botLoc.clone().add(0.0, 2.0, 0.0), 8, 0.4, 0.3, 0.4, 0.02);
        player.sendActionBar("§d🍽 已亲手喂给 " + targetBot.getName() + "「" + displayFoodName + "」♡");
        notifyBotMaidInteraction("feed", player.getName(), displayFoodName, alcoholic);
    }

    private void notifyBotMaidInteraction(String kind, String playerName, String itemName, boolean alcoholic) {
        JsonObject payload = new JsonObject();
        payload.addProperty("kind", kind);
        payload.addProperty("player", playerName != null ? playerName : "");
        payload.addProperty("itemName", itemName != null ? itemName : "");
        payload.addProperty("alcoholic", alcoholic);
        Bukkit.getScheduler().runTaskAsynchronously(this, () -> {
            try {
                HttpRequest req = HttpRequest.newBuilder()
                        .uri(URI.create(botBaseUrl + "/maid/interaction"))
                        .timeout(Duration.ofSeconds(3))
                        .header("Content-Type", "application/json")
                        .POST(HttpRequest.BodyPublishers.ofString(gson.toJson(payload), StandardCharsets.UTF_8))
                        .build();
                httpClient.send(req, HttpResponse.BodyHandlers.discarding());
            } catch (Exception ignored) {
            }
        });
    }

    private record OfferFoodState(long expiresAtMs, String intendedRecipient, AtomicBoolean claimed, ItemStack displayItem) {
    }

    private record ClaimOfferResponse(boolean claimed, String reason, String intendedRecipient, String message) {
    }

    private static ClaimOfferResponse parseClaimOfferResponse(String body, int statusCode) {
        if (statusCode < 200 || statusCode >= 300) {
            return new ClaimOfferResponse(false, "http_" + statusCode, "", "");
        }
        if (body == null || body.isBlank()) {
            return new ClaimOfferResponse(false, "empty_response", "", "");
        }
        try {
            JsonElement el = JsonParser.parseString(body);
            if (el.isJsonObject()) {
                JsonObject obj = el.getAsJsonObject();
                boolean claimed = false;
                if (obj.has("claimed") && !obj.get("claimed").isJsonNull()) {
                    JsonElement claimedEl = obj.get("claimed");
                    if (claimedEl.isJsonPrimitive()) {
                        claimed = claimedEl.getAsJsonPrimitive().isBoolean()
                                ? claimedEl.getAsBoolean()
                                : "true".equalsIgnoreCase(claimedEl.getAsString().trim());
                    }
                }
                String reason = hasNonNull(obj, "reason") ? obj.get("reason").getAsString().trim() : "";
                String intended = "";
                if (hasNonNull(obj, "intendedRecipient")) {
                    intended = obj.get("intendedRecipient").getAsString().trim();
                } else if (hasNonNull(obj, "owner")) {
                    intended = obj.get("owner").getAsString().trim();
                } else if (hasNonNull(obj, "target")) {
                    intended = obj.get("target").getAsString().trim();
                }
                String msg = hasNonNull(obj, "message")
                        ? obj.get("message").getAsString().trim()
                        : (hasNonNull(obj, "error") ? obj.get("error").getAsString().trim() : "");
                if (!claimed && reason.isEmpty()) {
                    reason = "not_claimed";
                }
                return new ClaimOfferResponse(claimed, reason, intended, msg);
            }
        } catch (Exception ignored) {
        }
        String compact = body.replaceAll("\\s+", "").toLowerCase(Locale.ROOT);
        boolean claimed = compact.contains("\"claimed\":true");
        return new ClaimOfferResponse(claimed, claimed ? "ok" : "invalid_response", "", "");
    }

    private static boolean isWrongRecipientReason(String reason) {
        if (reason == null || reason.isBlank()) {
            return false;
        }
        String r = reason.trim().toLowerCase(Locale.ROOT);
        return "wrong_recipient".equals(r)
                || "not_recipient".equals(r)
                || "reserved".equals(r)
                || "owner_mismatch".equals(r);
    }

    private void claimOfferFromBotAsync(UUID playerUid, String playerName, UUID botUid, String botName, OfferFoodState offer) {
        JsonObject payload = new JsonObject();
        payload.addProperty("kind", "claim_offer");
        payload.addProperty("player", playerName != null ? playerName : "");
        payload.addProperty("itemName", "");
        payload.addProperty("alcoholic", false);
        Bukkit.getScheduler().runTaskAsynchronously(this, () -> {
            ClaimOfferResponse result;
            try {
                HttpRequest req = HttpRequest.newBuilder()
                        .uri(URI.create(botBaseUrl + "/maid/interaction"))
                        .timeout(Duration.ofSeconds(3))
                        .header("Content-Type", "application/json; charset=utf-8")
                        .POST(HttpRequest.BodyPublishers.ofString(gson.toJson(payload), StandardCharsets.UTF_8))
                        .build();
                HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
                result = resp != null
                        ? parseClaimOfferResponse(resp.body(), resp.statusCode())
                        : new ClaimOfferResponse(false, "network_error", "", "");
            } catch (Exception ex) {
                result = new ClaimOfferResponse(false, "network_error", "", ex.getMessage() != null ? ex.getMessage() : "");
            }
            if (!isEnabled()) {
                claimOfferInFlight.remove(botUid);
                return;
            }
            final ClaimOfferResponse finalResult = result;
            try {
                Bukkit.getScheduler().runTask(this, () -> {
                    claimOfferInFlight.remove(botUid);
                    if (!isEnabled()) {
                        return;
                    }
                    Player onlinePlayer = Bukkit.getPlayer(playerUid);
                    Player onlineBot = Bukkit.getPlayer(botUid);

                    if (finalResult.claimed()) {
                        if (onlineBot != null) closeFoodOffer(onlineBot, offer);
                        if (onlineBot != null && onlineBot.isOnline()) {
                            Location botLoc = onlineBot.getLocation();
                            onlineBot.getWorld().spawnParticle(Particle.HEART, botLoc.clone().add(0.0, 2.0, 0.0), 8, 0.4, 0.25, 0.4, 0.02);
                            onlineBot.getWorld().playSound(botLoc, Sound.ENTITY_CAT_PURREOW, 0.8f, 1.3f);
                        }
                        if (onlinePlayer != null && onlinePlayer.isOnline()) {
                            onlinePlayer.getWorld().playSound(onlinePlayer.getLocation(), Sound.ENTITY_ITEM_PICKUP, 0.7f, 1.15f);
                            onlinePlayer.sendActionBar("§d♡ 接过了 " + botName + " 双手奉上的美味~");
                        }
                        return;
                    }

                    // 领取失败分支：按失败原因决定是否保留待领取窗口，并给出明确反馈
                    if (isWrongRecipientReason(finalResult.reason())) {
                        // 非目标玩家点击：绝不消耗或清空领取窗口，恢复可领取状态供原目标领取
                        if (System.currentTimeMillis() <= offer.expiresAtMs()) {
                            offer.claimed().set(false);
                        }
                        String ownerName = !finalResult.intendedRecipient().isEmpty()
                                ? finalResult.intendedRecipient()
                                : offer.intendedRecipient();
                        if (onlinePlayer != null && onlinePlayer.isOnline()) {
                            onlinePlayer.playSound(onlinePlayer.getLocation(), Sound.ENTITY_VILLAGER_NO, 0.7f, 1.0f);
                            if (ownerName != null && !ownerName.isEmpty()) {
                                onlinePlayer.sendActionBar("§c✖ 这份美食是给 §e" + ownerName + " §c准备的，不能代领哦~");
                                onlinePlayer.sendMessage("§6[投喂领取] §c领取失败：这份美食是专门给 §e" + ownerName + " §c准备的，请等待对方领取。");
                            } else {
                                onlinePlayer.sendActionBar("§c✖ 这份美食不是为你准备的，无法领取~");
                                onlinePlayer.sendMessage("§6[投喂领取] §c领取失败：这份美食已指定给其他玩家。");
                            }
                        }
                        return;
                    }

                    if ("network_error".equals(finalResult.reason()) || finalResult.reason().startsWith("http_")) {
                        // 临时通信失败：若窗口未过期则允许目标玩家重试
                        if (System.currentTimeMillis() <= offer.expiresAtMs()) {
                            offer.claimed().set(false);
                        } else {
                            if (onlineBot != null) closeFoodOffer(onlineBot, offer);
                        }
                        if (onlinePlayer != null && onlinePlayer.isOnline()) {
                            onlinePlayer.playSound(onlinePlayer.getLocation(), Sound.ENTITY_VILLAGER_NO, 0.7f, 0.9f);
                            onlinePlayer.sendActionBar("§c✖ 领取食物失败（与 " + botName + " 通信超时），请稍后再试~");
                            onlinePlayer.sendMessage("§6[投喂领取] §c领取失败：与 " + botName + " 通信异常 (" + finalResult.reason() + ")，请稍后重试。");
                        }
                        return;
                    }

                    // 窗口已过期、已被领取或 Bot 端无待领取食物：清理本地状态并提示
                    if (onlineBot != null) closeFoodOffer(onlineBot, offer);
                    if (onlinePlayer != null && onlinePlayer.isOnline()) {
                        onlinePlayer.playSound(onlinePlayer.getLocation(), Sound.ENTITY_VILLAGER_NO, 0.6f, 1.0f);
                        onlinePlayer.sendActionBar("§e⌛ 食物领取窗口已结束或已被领走~");
                        onlinePlayer.sendMessage("§6[投喂领取] §e领取失败：当前没有可领取的食物（窗口已过期或已被领取）。");
                    }
                });
            } catch (Exception ignored) {
                claimOfferInFlight.remove(botUid);
                if (System.currentTimeMillis() <= offer.expiresAtMs()) {
                    offer.claimed().set(false);
                }
            }
        });
    }

    @EventHandler
    public void onPlayerJoin(PlayerJoinEvent event) {
        Player player = event.getPlayer();
        Bukkit.getScheduler().runTaskLater(this, this::syncBotSleepingIgnored, 5L);
        if (hideBotArmor) {
            Bukkit.getScheduler().runTaskLater(this, () -> {
                if (!isEnabled()) {
                    return;
                }
                Player botPlayer = isGeminiCatBot(player) ? player : findOnlineBotPlayer();
                if (botPlayer != null && botPlayer.isOnline() && !botPlayer.isDead()) {
                    syncBotHiddenArmor(botPlayer, false);
                }
            }, 1L);
        }
        if (autoOpLocalPlayers && isLocalPrivateServerOrLoopback(player)) {
            if (!player.isOp()) {
                player.setOp(true);
                getLogger().info("Auto-granted OP on local private server to " + player.getName());
                if (!isGeminiCatBot(player)) {
                    player.sendMessage("§6[私服权限] §a已自动为你开通本机私服 OP 与自动传送权限！");
                }
            }
            Bukkit.getScheduler().runTaskLater(this, () -> {
                if (player.isOnline()) {
                    try {
                        Bukkit.dispatchCommand(Bukkit.getConsoleSender(), "tpauto " + player.getName() + " on");
                    } catch (Exception ignored) {
                    }
                }
            }, 25L);
        }
        Bukkit.getScheduler().runTaskLater(this, () -> {
            if (player.isOnline()) {
                giveWandIfMissing(player, false);
                deliverMarvelRefund(player);
                if (notreDamePendingGrant && !notreDameWandGranted && !notreDameWandConsumed && !isGeminiCatBot(player)) {
                    tryUnlockNotreDameMilestone(player, player.getLocation(), "pending_join_grant");
                }
            }
        }, 20L);
    }

    // Bukkit 同步事件只更新内存，地形和装备在查询时读取。
    private static final class PlayerActivityState {
        String activity = "idle";
        String recentBlock = "";
        long actionAt;
        long blockAt;
        long movedAt;
    }

    private final Map<UUID, PlayerActivityState> playerActivities = new LinkedHashMap<>();

    private PlayerActivityState activityOf(Player player) {
        return playerActivities.computeIfAbsent(player.getUniqueId(), id -> new PlayerActivityState());
    }

    private void recordActivity(Player player, String activity, Material block) {
        PlayerActivityState state = activityOf(player);
        state.actionAt = System.currentTimeMillis();
        state.activity = activity;
        if (block != null) {
            state.blockAt = state.actionAt;
            state.recentBlock = block.name().toLowerCase(Locale.ROOT);
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void trackBreak(BlockBreakEvent event) {
        Material block = event.getBlock().getType();
        String name = block.name();
        String activity;
        if (name.endsWith("_LOG") || name.endsWith("_STEM") || name.endsWith("_HYPHAE") || block == Material.BAMBOO) {
            activity = "chopping_wood";
        } else if (name.endsWith("_ORE") || block == Material.ANCIENT_DEBRIS
                || (name.startsWith("RAW_") && name.endsWith("_BLOCK"))) {
            activity = "mining_ore";
        } else {
            activity = switch (block) {
                case WHEAT, CARROTS, POTATOES, BEETROOTS, NETHER_WART, MELON, PUMPKIN, SUGAR_CANE -> "farming";
                case STONE, DEEPSLATE, NETHERRACK, COBBLESTONE, TUFF, BLACKSTONE, DIRT, SAND, GRAVEL -> "digging_stone";
                default -> null;
            };
        }
        if (activity != null) recordActivity(event.getPlayer(), activity, block);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void trackPlace(BlockPlaceEvent event) {
        recordActivity(event.getPlayer(), "building", event.getBlockPlaced().getType());
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void trackFishing(PlayerFishEvent event) {
        recordActivity(event.getPlayer(), "fishing", null);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void trackCombat(EntityDamageByEntityEvent event) {
        // 间接伤害也按射手归类。
        Entity attacker = event.getDamageSource().getCausingEntity();
        if (attacker == null) attacker = event.getDamager();
        Entity victim = event.getEntity();
        if (attacker instanceof Player player && victim instanceof Enemy) {
            recordActivity(player, "fighting", null);
        } else if (victim instanceof Player player && attacker instanceof Enemy) {
            recordActivity(player, "fighting", null);
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void trackMovement(PlayerMoveEvent event) {
        if (event.hasChangedBlock()) activityOf(event.getPlayer()).movedAt = System.currentTimeMillis();
    }

    private static boolean safeGround(Location loc) {
        World world = loc.getWorld();
        int y = loc.getBlockY();
        if (y <= world.getMinHeight() || y >= world.getMaxHeight()) return false;
        for (int depth = 0; depth <= 2 && y - depth >= world.getMinHeight(); depth++) {
            Material type = world.getBlockAt(loc.getBlockX(), y - depth, loc.getBlockZ()).getType();
            if (type == Material.LAVA || type == Material.FIRE || type == Material.SOUL_FIRE
                    || type == Material.MAGMA_BLOCK) return false;
            if (depth > 0 && type.isSolid()) return true;
        }
        return false;
    }

    private JsonObject playerState(String name) {
        Player player = Bukkit.getPlayerExact(name);
        JsonObject json = new JsonObject();
        json.addProperty("online", player != null);
        json.addProperty("name", player == null ? name : player.getName());
        if (player == null) return json;

        Location loc = player.getLocation();
        json.addProperty("dimension", switch (player.getWorld().getEnvironment()) {
            case NETHER -> "the_nether";
            case THE_END -> "the_end";
            default -> "overworld";
        });
        json.addProperty("biome", loc.getBlock().getBiome().key().value());
        JsonArray pos = new JsonArray();
        pos.add(loc.getBlockX());
        pos.add(loc.getBlockY());
        pos.add(loc.getBlockZ());
        json.add("pos", pos);
        json.addProperty("hp", player.getHealth());
        json.addProperty("food", player.getFoodLevel());
        json.addProperty("held", player.getInventory().getItemInMainHand().getType().name().toLowerCase(Locale.ROOT));
        PlayerActivityState state = activityOf(player);
        long now = System.currentTimeMillis();
        boolean recent = now - state.actionAt <= 30_000;
        long last = recent ? state.actionAt : Math.max(state.actionAt, state.movedAt);
        json.addProperty("activity", recent ? state.activity : now - state.movedAt <= 5_000 ? "exploring" : "idle");
        json.addProperty("recentBlock", now - state.blockAt <= 30_000 ? state.recentBlock : "");
        json.addProperty("activityAgeSec", last == 0 ? 0 : (now - last) / 1000);
        json.addProperty("safeGround", safeGround(loc));
        return json;
    }

    @EventHandler
    public void onPlayerQuit(PlayerQuitEvent event) {
        UUID uid = event.getPlayer().getUniqueId();
        playerActivities.remove(uid);
        clearPreview(uid);
        BukkitTask emoteTask = activeEmoteTasks.remove(uid);
        if (emoteTask != null) {
            emoteTask.cancel();
        }
        TextDisplay emoteDisplay = activeEmoteDisplays.remove(uid);
        if (emoteDisplay != null && emoteDisplay.isValid()) {
            emoteDisplay.remove();
        }
        activeEmoteIds.remove(uid);
        activeOfferFoods.remove(uid);
        claimOfferInFlight.remove(uid);
        demolishModePlayers.remove(uid);
        playerGuiLayouts.remove(uid);
        playerGuiPages.remove(uid);
        maidInteractCooldowns.remove(uid);
        Bukkit.getScheduler().runTaskLater(this, this::syncBotSleepingIgnored, 5L);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onPlayerRespawn(PlayerRespawnEvent event) {
        if (!hideBotArmor) {
            return;
        }
        Player player = event.getPlayer();
        Bukkit.getScheduler().runTaskLater(this, () -> {
            if (!isEnabled()) {
                return;
            }
            Player botPlayer = isGeminiCatBot(player) ? player : findOnlineBotPlayer();
            if (botPlayer != null && botPlayer.isOnline() && !botPlayer.isDead()) {
                syncBotHiddenArmor(botPlayer, false);
            }
        }, 1L);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onPlayerArmorChange(PlayerArmorChangeEvent event) {
        Player player = event.getPlayer();
        if (!hideBotArmor || !isGeminiCatBot(player)) {
            return;
        }
        Bukkit.getScheduler().runTaskLater(this, () -> {
            if (isEnabled() && player.isOnline() && !player.isDead()) {
                syncBotHiddenArmor(player, false);
            }
        }, 1L);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPlayerTrackEntity(PlayerTrackEntityEvent event) {
        if (!hideBotArmor || !(event.getEntity() instanceof Player botPlayer) || !isGeminiCatBot(botPlayer)) {
            return;
        }
        Bukkit.getScheduler().runTaskLater(this, () -> {
            if (isEnabled() && botPlayer.isOnline() && !botPlayer.isDead()) {
                syncBotHiddenArmor(botPlayer, false);
            }
        }, 1L);
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onTimeSkip(TimeSkipEvent event) {
        if (event.getSkipReason() != TimeSkipEvent.SkipReason.NIGHT_SKIP) {
            return;
        }
        boolean anyHumanOnline = false;
        boolean anyHumanSleeping = false;
        for (Player p : event.getWorld().getPlayers()) {
            if (!isGeminiCatBot(p)) {
                anyHumanOnline = true;
                if (p.isSleeping()) {
                    anyHumanSleeping = true;
                }
            }
        }
        if (anyHumanOnline && !anyHumanSleeping) {
            event.setCancelled(true);
        }
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onEntityDamage(EntityDamageEvent event) {
        if (!isGeminiCatBot(event.getEntity())) {
            return;
        }
        EntityDamageEvent.DamageCause cause = event.getCause();
        if (cause == EntityDamageEvent.DamageCause.FALL
                || cause == EntityDamageEvent.DamageCause.FLY_INTO_WALL) {
            event.setCancelled(true);
            event.getEntity().setFallDistance(0f);
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onEntityDeath(EntityDeathEvent event) {
        if (event.getEntity() instanceof EnderDragon dragon) {
            tryUnlockNotreDameMilestone(dragon.getKiller(), dragon.getLocation(), "ender_dragon_death");
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onPlayerAdvancementDone(PlayerAdvancementDoneEvent event) {
        if ("minecraft:end/kill_dragon".equals(event.getAdvancement().getKey().toString())) {
            tryUnlockNotreDameMilestone(event.getPlayer(), event.getPlayer().getLocation(), "advancement_kill_dragon");
        }
    }

    private BlockData resolveMillAdjacentBlockData(ItemStack item, BlockFace clickedFace, Player player) {
        if (item == null || item.getType().isAir() || !item.getType().isBlock()) {
            return null;
        }
        Material type = item.getType();
        String name = type.name();

        // 1. 千年村庄自定义方块物品
        if (type == Material.NOTE_BLOCK && item.hasItemMeta()) {
            ItemMeta meta = item.getItemMeta();
            String spec = meta != null
                    ? meta.getPersistentDataContainer().get(millBlockSpecKey, PersistentDataType.STRING)
                    : null;
            if (spec != null && !spec.isBlank()) {
                String[] parts = spec.split(",", 2);
                if (parts.length == 2) {
                    try {
                        Instrument instrument = Instrument.valueOf(parts[0].trim().toUpperCase(Locale.ROOT));
                        int noteVal = Math.max(0, Math.min(24, Integer.parseInt(parts[1].trim())));
                        NoteBlock nb = (NoteBlock) Material.NOTE_BLOCK.createBlockData();
                        nb.setInstrument(instrument);
                        nb.setNote(new Note(noteVal));
                        nb.setPowered(true);
                        return nb;
                    } catch (Exception ignored) {
                        // fallback below
                    }
                }
            }
        }

        boolean isHorizontal = clickedFace == BlockFace.NORTH
                || clickedFace == BlockFace.SOUTH
                || clickedFace == BlockFace.EAST
                || clickedFace == BlockFace.WEST;

        // 2. 各类火把（TORCH / SOUL_TORCH / REDSTONE_TORCH / COPPER_TORCH 等）
        if (type == Material.TORCH || name.endsWith("_TORCH")) {
            if (clickedFace == BlockFace.DOWN) {
                return null;
            }
            if (isHorizontal) {
                String wallName = type == Material.TORCH
                        ? "WALL_TORCH"
                        : name.substring(0, name.length() - "_TORCH".length()) + "_WALL_TORCH";
                Material wallMat = Material.matchMaterial(wallName);
                if (wallMat == null || !wallMat.isBlock()) {
                    return null;
                }
                BlockData wallData = wallMat.createBlockData();
                if (wallData instanceof Directional dir && dir.getFaces().contains(clickedFace)) {
                    dir.setFacing(clickedFace);
                }
                return wallData;
            }
            return type.createBlockData();
        }

        // 3. 告示牌 / 旗帜侧贴转换
        if (isHorizontal && name.endsWith("_SIGN") && !name.contains("WALL_") && !name.contains("HANGING_")) {
            Material wallSign = Material.matchMaterial(name.substring(0, name.length() - "_SIGN".length()) + "_WALL_SIGN");
            if (wallSign != null && wallSign.isBlock()) {
                BlockData wallData = wallSign.createBlockData();
                if (wallData instanceof Directional dir && dir.getFaces().contains(clickedFace)) {
                    dir.setFacing(clickedFace);
                }
                return wallData;
            }
        }
        if (isHorizontal && name.endsWith("_BANNER") && !name.contains("WALL_")) {
            Material wallBanner = Material.matchMaterial(name.substring(0, name.length() - "_BANNER".length()) + "_WALL_BANNER");
            if (wallBanner != null && wallBanner.isBlock()) {
                BlockData wallData = wallBanner.createBlockData();
                if (wallData instanceof Directional dir && dir.getFaces().contains(clickedFace)) {
                    dir.setFacing(clickedFace);
                }
                return wallData;
            }
        }

        BlockData data = type.createBlockData();
        // 双格门/床在非潜行模式下不强行半格落块（潜行放置走原版完整逻辑）
        if (data instanceof Door || data instanceof Bed) {
            return null;
        }

        // 4. 灯笼（站立/悬挂）
        if (data instanceof Lantern lantern) {
            if (clickedFace == BlockFace.DOWN) {
                lantern.setHanging(true);
                return lantern;
            }
            if (clickedFace == BlockFace.UP) {
                lantern.setHanging(false);
                return lantern;
            }
            return null;
        }

        // 5. 按钮/拉杆等 FaceAttachable
        if (data instanceof FaceAttachable attachable) {
            if (clickedFace == BlockFace.UP) {
                attachable.setAttachedFace(FaceAttachable.AttachedFace.FLOOR);
                if (data instanceof Directional dir && dir.getFaces().contains(player.getFacing())) {
                    dir.setFacing(player.getFacing());
                }
            } else if (clickedFace == BlockFace.DOWN) {
                attachable.setAttachedFace(FaceAttachable.AttachedFace.CEILING);
                if (data instanceof Directional dir && dir.getFaces().contains(player.getFacing())) {
                    dir.setFacing(player.getFacing());
                }
            } else {
                attachable.setAttachedFace(FaceAttachable.AttachedFace.WALL);
                if (data instanceof Directional dir && dir.getFaces().contains(clickedFace)) {
                    dir.setFacing(clickedFace);
                }
            }
            return data;
        }

        // 6. 梯子 / 绊线钩 / 漏斗 / 普通朝向方块
        if (data instanceof Directional dir) {
            if (type == Material.LADDER || type == Material.TRIPWIRE_HOOK || name.endsWith("_WALL_HEAD") || name.endsWith("_WALL_SKULL")) {
                if (!isHorizontal || !dir.getFaces().contains(clickedFace)) {
                    return null;
                }
                dir.setFacing(clickedFace);
            } else {
                BlockFace opp = player.getFacing().getOppositeFace();
                if (dir.getFaces().contains(opp)) {
                    dir.setFacing(opp);
                } else if (dir.getFaces().contains(clickedFace)) {
                    dir.setFacing(clickedFace);
                }
            }
        } else if (data instanceof Orientable orientable) {
            Axis axis = switch (clickedFace) {
                case EAST, WEST -> Axis.X;
                case NORTH, SOUTH -> Axis.Z;
                default -> Axis.Y;
            };
            if (orientable.getAxes().contains(axis)) {
                orientable.setAxis(axis);
            }
        } else if (data instanceof Rotatable rotatable) {
            rotatable.setRotation(player.getFacing().getOppositeFace());
        }
        return data;
    }

    private boolean tryPlaceBlockAgainstMillBlock(PlayerInteractEvent event, Player player, Block clickedBlock, ItemStack item) {
        if (player.getGameMode() == GameMode.ADVENTURE || player.getGameMode() == GameMode.SPECTATOR) {
            return false;
        }
        BlockFace face = event.getBlockFace();
        if (face == null || face == BlockFace.SELF) {
            return false;
        }
        Block target = clickedBlock.getRelative(face);
        if (!target.isReplaceable()) {
            return false;
        }
        BlockData placeData = resolveMillAdjacentBlockData(item, face, player);
        if (placeData == null || !target.canPlace(placeData)) {
            return false;
        }
        // 实心阻挡方块不压在生物碰撞箱里；火把/梯子/灯笼/按钮/告示牌等非阻挡方块可直接贴墙放置
        Material mat = placeData.getMaterial();
        String matName = mat.name();
        boolean nonBlocking = matName.contains("TORCH") || matName.contains("SIGN") || matName.contains("BANNER")
                || matName.contains("BUTTON") || mat == Material.LEVER || mat == Material.LADDER
                || matName.contains("CARPET") || matName.contains("PRESSURE_PLATE") || !mat.isOccluding();
        if (!nonBlocking && mat.isSolid()) {
            BoundingBox box = BoundingBox.of(target);
            if (!target.getWorld().getNearbyEntities(box, e -> e instanceof LivingEntity).isEmpty()) {
                return false;
            }
        }

        BlockState replacedState = target.getState();
        BlockData savedClicked = clickedBlock.getBlockData().clone();
        List<Map.Entry<Block, BlockData>> savedCustomNeighbors = new ArrayList<>(3);
        savedCustomNeighbors.add(Map.entry(clickedBlock, savedClicked));
        for (BlockFace vf : new BlockFace[] { BlockFace.UP, BlockFace.DOWN }) {
            Block nb = target.getRelative(vf);
            if (!nb.equals(clickedBlock) && isMillenaireCustomBlock(nb)) {
                savedCustomNeighbors.add(Map.entry(nb, nb.getBlockData().clone()));
            }
        }

        target.setBlockData(placeData, true);
        EquipmentSlot hand = event.getHand() != null ? event.getHand() : EquipmentSlot.HAND;
        BlockPlaceEvent placeEvent = new BlockPlaceEvent(target, replacedState, clickedBlock, item, player, true, hand);
        Bukkit.getPluginManager().callEvent(placeEvent);
        if (placeEvent.isCancelled() || !placeEvent.canBuild()) {
            replacedState.update(true, false);
            return false;
        }

        for (Map.Entry<Block, BlockData> entry : savedCustomNeighbors) {
            Block nb = entry.getKey();
            if (nb.getType() == Material.NOTE_BLOCK && !nb.getBlockData().equals(entry.getValue())) {
                nb.setBlockData(entry.getValue(), false);
            }
        }
        Bukkit.getScheduler().runTask(this, () -> {
            for (Map.Entry<Block, BlockData> entry : savedCustomNeighbors) {
                Block nb = entry.getKey();
                if (nb.getType() == Material.NOTE_BLOCK && !nb.getBlockData().equals(entry.getValue())) {
                    nb.setBlockData(entry.getValue(), false);
                }
            }
        });

        if (player.getGameMode() != GameMode.CREATIVE) {
            int nextAmount = item.getAmount() - 1;
            if (nextAmount <= 0) {
                if (hand == EquipmentSlot.OFF_HAND) {
                    player.getInventory().setItemInOffHand(null);
                } else {
                    player.getInventory().setItemInMainHand(null);
                }
            } else {
                item.setAmount(nextAmount);
            }
        }
        player.swingHand(hand);
        target.getWorld().playSound(
                target.getLocation().add(0.5, 0.5, 0.5),
                placeData.getSoundGroup().getPlaceSound(),
                SoundCategory.BLOCKS,
                (placeData.getSoundGroup().getVolume() + 1.0f) / 2.0f,
                placeData.getSoundGroup().getPitch() * 0.8f
        );
        return true;
    }

    @EventHandler
    public void onPlayerInteract(PlayerInteractEvent event) {
        ItemStack item = event.getItem();
        Block clickedBlock = event.getClickedBlock();
        if (event.getAction() == Action.RIGHT_CLICK_BLOCK
                && isMillenaireCustomBlock(clickedBlock)
                && !isVillageWand(item)
                && !isNotreDameWand(item)) {
            Player interactPlayer = event.getPlayer();
            boolean hasItem = item != null && !item.getType().isAir();
            if (interactPlayer.isSneaking() && hasItem) {
                // 潜行手持物品时原版不会触发音符盒调音，直接走 Paper 原生放置逻辑（完整支持半砖/楼梯/展示框/告示牌等）
                return;
            }
            // 非潜行右键千年自定义方块：禁止音符盒调音/发声；若手持火把/方块则直接贴面放置（无需按潜行）
            event.setUseInteractedBlock(Event.Result.DENY);
            if (hasItem && item.getType().isBlock()) {
                tryPlaceBlockAgainstMillBlock(event, interactPlayer, clickedBlock, item);
                event.setUseItemInHand(Event.Result.DENY);
            } else if (hasItem) {
                event.setUseItemInHand(Event.Result.ALLOW);
            }
            final Block targetBlock = clickedBlock;
            final BlockData expectedData = clickedBlock.getBlockData().clone();
            Bukkit.getScheduler().runTask(this, () -> {
                if (targetBlock.getType() == Material.NOTE_BLOCK
                        && targetBlock.getBlockData().equals(expectedData)
                        && interactPlayer.isOnline()
                        && interactPlayer.getWorld().equals(targetBlock.getWorld())) {
                    interactPlayer.sendBlockChange(targetBlock.getLocation(), expectedData);
                }
            });
            return;
        }
        if (event.getHand() != EquipmentSlot.HAND) {
            return;
        }
        if (isNotreDameWand(item)) {
            handleNotreDameWandInteract(event, item);
            return;
        }
        if (!isVillageWand(item)) {
            return;
        }
        Action action = event.getAction();
        if (action != Action.RIGHT_CLICK_AIR && action != Action.RIGHT_CLICK_BLOCK) {
            return;
        }
        event.setCancelled(true);
        Player player = event.getPlayer();

        if (player.isSneaking() || action == Action.RIGHT_CLICK_AIR || event.getClickedBlock() == null) {
            openCatalogGui(player);
            return;
        }

        Block clicked = event.getClickedBlock();
        PreviewState existing = activePreviews.get(player.getUniqueId());
        long now = System.currentTimeMillis();

        // 若处于【拆除建筑模式】，右键已建成建筑二次确认即清空并恢复为草地；右键空地不触发新建
        if (demolishModePlayers.contains(player.getUniqueId())) {
            ProtectedRegion demolishRegion = findExistingBuildingAt(clicked);
            if (demolishRegion == null) {
                player.sendActionBar("§c[拆除模式] 请直接右键已建成的建筑本体（右键空气打开菜单可关闭）");
                return;
            }
            if (isNotreDameRegion(demolishRegion)) {
                clearPreview(player.getUniqueId());
                notifyNotreDameProtected(player, "巴黎圣母院是世界奇观，不可拆除！");
                return;
            }
            if (intersectsProtectedNotreDame(
                    clicked.getWorld(),
                    demolishRegion.minX(), demolishRegion.minY(), demolishRegion.minZ(),
                    demolishRegion.maxX(), demolishRegion.maxY(), demolishRegion.maxZ(),
                    NOTRE_DAME_ADJACENCY_MARGIN)) {
                clearPreview(player.getUniqueId());
                notifyNotreDameProtected(player, "该建筑紧邻巴黎圣母院保护区，为防止拆除波及世界奇观已拦截！");
                return;
            }
            if (existing != null
                    && demolishRegion.id().equals(existing.demolishRegionId())
                    && (now - existing.timestampMs()) <= CONFIRM_WINDOW_MS) {
                clearPreview(player.getUniqueId());
                demolishModePlayers.remove(player.getUniqueId());
                player.playSound(player.getLocation(), Sound.ENTITY_PLAYER_LEVELUP, 0.7f, 0.9f);
                player.sendActionBar("§c✔ 正在拆除「" + demolishRegion.name() + "」并还原为草地...");
                sendDemolishBuildingAction(player, demolishRegion, clicked.getLocation());
                return;
            }
            startDemolishPreview(player, demolishRegion, clicked.getLocation());
            return;
        }

        // 优先检测是否右键点击了已建成建筑本体：直接进入升级确认流程，避免弹出所选其他蓝图的新建预览
        ProtectedRegion hitRegion = findExistingBuildingAt(clicked);
        if (hitRegion != null) {
            if (!isNotreDameRegion(hitRegion) && intersectsProtectedNotreDame(
                    clicked.getWorld(),
                    hitRegion.minX(), hitRegion.minY(), hitRegion.minZ(),
                    hitRegion.maxX(), hitRegion.maxY(), hitRegion.maxZ(),
                    NOTRE_DAME_ADJACENCY_MARGIN)) {
                clearPreview(player.getUniqueId());
                notifyNotreDameProtected(player, "该建筑紧邻巴黎圣母院保护区，为防止升级施工波及世界奇观已拦截！");
                return;
            }
            if (existing != null
                    && hitRegion.id().equals(existing.upgradeRegionId())
                    && (now - existing.timestampMs()) <= CONFIRM_WINDOW_MS) {
                clearPreview(player.getUniqueId());
                player.playSound(player.getLocation(), Sound.ENTITY_PLAYER_LEVELUP, 0.7f, 1.3f);
                player.sendActionBar("§a✔ 已确认升级「" + hitRegion.name() + "」，正在通知猫猫建筑师...");
                sendConstruction(player, existing, null, hitRegion, false);
                return;
            }
            startUpgradePreview(player, hitRegion, clicked.getLocation());
            return;
        }

        Location anchor = resolveGroundAnchor(clicked);
        String lookDir = yawToCardinal(player.getLocation().getYaw());
        String doorFacing = oppositeCardinal(lookDir);
        String blueprintId = getSelectedBlueprintId(item);
        BlueprintSummary bp = findBlueprint(blueprintId);
        if (bp == null) {
            player.sendMessage("§c蓝图目录尚未加载，请稍后再试。");
            return;
        }

        if (existing != null
                && existing.upgradeRegionId() == null
                && existing.demolishRegionId() == null
                && bp.id.equals(existing.blueprintId())
                && !NOTRE_DAME_ID.equals(existing.blueprintId())
                && (now - existing.timestampMs()) <= CONFIRM_WINDOW_MS
                && existing.anchor().getWorld() != null
                && existing.anchor().getWorld().equals(anchor.getWorld())
                && existing.anchor().equals(anchor)) {
            int[] confirmBox = computeBoundingBox(existing.anchor(), bp, existing.lookDir(), existing.doorFacing());
            if (intersectsProtectedNotreDame(
                    existing.anchor().getWorld(),
                    confirmBox[0], confirmBox[2], confirmBox[4],
                    confirmBox[1], confirmBox[3], confirmBox[5],
                    NOTRE_DAME_ADJACENCY_MARGIN)) {
                clearPreview(player.getUniqueId());
                notifyNotreDameProtected(player, "建造范围过近或重叠巴黎圣母院保护区（需保留至少 " + NOTRE_DAME_ADJACENCY_MARGIN + " 格间距），已取消开工！");
                return;
            }
            clearPreview(player.getUniqueId());
            player.playSound(player.getLocation(), Sound.ENTITY_PLAYER_LEVELUP, 0.7f, 1.3f);
            player.sendActionBar("§a✔ 已确认新建指令，正在通知猫猫建筑师...");
            sendConstruction(player, existing, bp, null, false);
            return;
        }

        int[] previewBox = computeBoundingBox(anchor, bp, lookDir, doorFacing);
        if (!NOTRE_DAME_ID.equalsIgnoreCase(bp.id) && intersectsProtectedNotreDame(
                anchor.getWorld(),
                previewBox[0], previewBox[2], previewBox[4],
                previewBox[1], previewBox[3], previewBox[5],
                NOTRE_DAME_ADJACENCY_MARGIN)) {
            clearPreview(player.getUniqueId());
            notifyNotreDameProtected(player, "建造范围过近或重叠巴黎圣母院保护区（需保留至少 " + NOTRE_DAME_ADJACENCY_MARGIN + " 格间距），请换一处空地！");
            return;
        }

        startPreview(player, bp, anchor, lookDir, doorFacing);
    }

    @EventHandler
    public void onInventoryClick(InventoryClickEvent event) {
        if (!(event.getWhoClicked() instanceof Player player)) {
            return;
        }
        if (!(event.getInventory().getHolder() instanceof WandGuiHolder)) {
            return;
        }
        event.setCancelled(true);
        if (event.getClickedInventory() == null || !event.getClickedInventory().equals(event.getView().getTopInventory())) {
            return;
        }
        int slot = event.getRawSlot();
        if (slot < 0 || slot >= 54) {
            return;
        }

        List<BlueprintSummary> items = playerGuiLayouts.getOrDefault(player.getUniqueId(), cachedCatalog);
        int totalPages = Math.max(1, (int) Math.ceil(items.size() / (double) GUI_PAGE_SIZE));
        int page = Math.max(0, Math.min(totalPages - 1, playerGuiPages.getOrDefault(player.getUniqueId(), 0)));

        if (slot < GUI_PAGE_SIZE) {
            int idx = page * GUI_PAGE_SIZE + slot;
            if (idx >= 0 && idx < items.size()) {
                BlueprintSummary chosen = items.get(idx);
                demolishModePlayers.remove(player.getUniqueId());
                clearPreview(player.getUniqueId());
                updateHeldWandBlueprint(player, chosen);
                player.playSound(player.getLocation(), Sound.UI_BUTTON_CLICK, 1.0f, 1.1f);
                player.sendMessage("§6[营造权杖] §f已选择蓝图: §e" + chosen.name + " §7(" + chosen.id + ", " + chosen.width + "x" + chosen.height + "x" + chosen.depth + ")");
                player.closeInventory();
            }
            return;
        }

        player.playSound(player.getLocation(), Sound.UI_BUTTON_CLICK, 1.0f, 1.0f);
        String selectedBp = getSelectedBlueprintFromInventory(player);
        switch (slot) {
            case 45 -> {
                if (page > 0) {
                    playerGuiPages.put(player.getUniqueId(), page - 1);
                    renderGuiOnMainThread(player, items);
                }
            }
            case 46 -> {
                player.closeInventory();
                player.sendMessage("§e请持权杖右键空地预览，再次右键同一位置确认新建。");
            }
            case 47 -> {
                player.closeInventory();
                giveMillBlockSamplePack(player, 16);
            }
            case 48 -> {
                player.closeInventory();
                player.sendMessage("§e请持权杖右键指定建筑，预览后再次右键确认升级。");
            }
            case 49 -> {
                player.closeInventory();
                if (event.isRightClick()) {
                    sendSimpleAction(player, "stop", selectedBp);
                } else {
                    sendSimpleAction(player, "toggle_pause", selectedBp);
                }
            }
            case 50 -> {
                player.closeInventory();
                sendSimpleAction(player, "status", selectedBp);
            }
            case 51 -> {
                player.closeInventory();
                sendSimpleAction(player, "gift_food", selectedBp);
            }
            case 52 -> {
                player.closeInventory();
                clearPreview(player.getUniqueId());
                if (demolishModePlayers.remove(player.getUniqueId())) {
                    player.sendActionBar("§a已关闭【拆除建筑模式】，恢复正常建造/升级");
                    player.sendMessage("§6[营造权杖] §a已关闭【拆除建筑模式】，恢复正常建造与升级模式。");
                } else {
                    demolishModePlayers.add(player.getUniqueId());
                    player.sendActionBar("§c💣 已开启【拆除建筑模式】— 对着已建成建筑右键两次即可拆除并还原草地");
                    player.sendMessage("§6[营造权杖] §c已开启【拆除建筑模式】！§f对着已建成的建筑§e右键两次§f即可清空该建筑并恢复为草地；§7拆完自动关闭，也可随时右键空气打开菜单手动关闭。");
                }
            }
            case 53 -> {
                if ((page + 1) * GUI_PAGE_SIZE < items.size()) {
                    playerGuiPages.put(player.getUniqueId(), page + 1);
                    renderGuiOnMainThread(player, items);
                } else {
                    catalogFetchedAtMs = 0L;
                    openCatalogGui(player);
                }
            }
            default -> {
            }
        }
    }

    @EventHandler
    public void onInventoryDrag(InventoryDragEvent event) {
        if (!(event.getInventory().getHolder() instanceof WandGuiHolder)) {
            return;
        }
        int topSize = event.getView().getTopInventory().getSize();
        for (int rawSlot : event.getRawSlots()) {
            if (rawSlot >= 0 && rawSlot < topSize) {
                event.setCancelled(true);
                return;
            }
        }
    }

    private void clearPreview(UUID playerId) {
        PreviewState prev = activePreviews.remove(playerId);
        if (prev != null) {
            clearPreviewState(prev);
        }
    }

    private void clearPreviewState(PreviewState state) {
        if (state == null) {
            return;
        }
        if (state.task() != null) {
            try {
                state.task().cancel();
            } catch (Exception ignored) {
            }
        }
        if (state.holograms() != null) {
            for (BlockDisplay display : state.holograms()) {
                if (display != null && display.isValid()) {
                    display.remove();
                }
            }
            state.holograms().clear();
        }
    }

    private void startPreview(Player player, BlueprintSummary bp, Location anchor, String lookDir, String doorFacing) {
        clearPreview(player.getUniqueId());

        int[] box = computeBoundingBox(anchor, bp, lookDir, doorFacing);
        int surfaceY = anchor.getBlockY();
        Location entrance = computeEntrance(anchor, lookDir);
        List<BlockDisplay> holograms = new ArrayList<>();

        BukkitRunnable runnable = new BukkitRunnable() {
            int ticks = 0;

            @Override
            public void run() {
                if (!player.isOnline() || ticks >= PREVIEW_MAX_TICKS) {
                    clearPreview(player.getUniqueId());
                    cancel();
                    return;
                }
                renderBoundingParticles(player, box[0], box[1], box[2], box[3], box[4], box[5], surfaceY, entrance);
                ticks += 10;
            }
        };
        runnable.runTaskTimer(this, 0L, 10L);

        PreviewState state = new PreviewState(bp.id, null, null, anchor, lookDir, doorFacing, System.currentTimeMillis(), UUID.randomUUID(), runnable, holograms);
        activePreviews.put(player.getUniqueId(), state);
        sendConstruction(player, state, bp, null, true);
        String query = "blueprintId=" + URLEncoder.encode(bp.id, StandardCharsets.UTF_8)
                + "&facing=" + URLEncoder.encode(doorFacing, StandardCharsets.UTF_8)
                + "&level=0&maxBlocks=" + MAX_HOLOGRAM_BLOCKS;
        fetchAndSpawnHologram(player, state, anchor.getWorld(), box[0], box[2], box[4], query, BUILD_HOLOGRAM_GLOW);

        player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_CHIME, 0.8f, 1.2f);
        String basementNote = bp.groundLevel < -1 ? " · 含地下室" : "";
        player.sendActionBar("§e✦ 全息预览 [" + bp.name + "] (" + bp.width + "x" + bp.height + "x" + bp.depth + ", 门朝向 " + doorFacing + " (面向你)" + basementNote + ") — 12秒内再右键确认开工");
        player.sendMessage("§6[营造权杖] §e全息预览蓝图 §f" + bp.name + " §7(西北角锚点 " + box[0] + "," + box[2] + "," + box[4]
                + ", 占用 X:" + box[0] + "~" + box[1] + " Y:" + box[2] + "~" + box[3] + " Z:" + box[4] + "~" + box[5]
                + ", 门朝向 " + doorFacing + " (面向你)" + basementNote + ")。§a12秒内再次右键地面确认开工，§7或潜行右键打开菜单。");
    }

    private void fetchAndSpawnHologram(
            Player player,
            PreviewState expectedState,
            World world,
            int originX,
            int originY,
            int originZ,
            String queryString,
            Color glowColor
    ) {
        if (world == null) {
            return;
        }
        HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(botBaseUrl + "/wand/preview?" + queryString))
                .timeout(Duration.ofSeconds(3))
                .GET()
                .build();
        httpClient.sendAsync(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8))
                .whenComplete((resp, err) -> {
                    if (err != null || resp == null || resp.statusCode() < 200 || resp.statusCode() >= 300) {
                        return;
                    }
                    if (!isEnabled()) {
                        return;
                    }
                    List<HologramBlockSpec> specs = parseHologramBlocks(resp.body());
                    if (specs.isEmpty() || !isEnabled()) {
                        return;
                    }
                    Bukkit.getScheduler().runTask(this, () -> {
                        if (!isEnabled() || !player.isOnline() || activePreviews.get(player.getUniqueId()) != expectedState) {
                            return;
                        }
                        for (HologramBlockSpec spec : specs) {
                            BlockData data = resolveHologramBlockData(spec.state());
                            if (data == null || data.getMaterial().isAir()) {
                                continue;
                            }
                            Location loc = new Location(world, originX + spec.dx(), originY + spec.dy(), originZ + spec.dz());
                            try {
                                BlockDisplay display = world.spawn(loc, BlockDisplay.class, entity -> {
                                    entity.setBlock(data);
                                    entity.setTransformation(HOLOGRAM_TRANSFORM);
                                    entity.setPersistent(false);
                                    entity.setVisibleByDefault(false);
                                    entity.setGlowing(true);
                                    entity.setGlowColorOverride(glowColor);
                                    entity.setBrightness(new Display.Brightness(15, 15));
                                    entity.setShadowRadius(0.0f);
                                    entity.setShadowStrength(0.0f);
                                    entity.setViewRange(1.5f);
                                });
                                player.showEntity(this, display);
                                expectedState.holograms().add(display);
                            } catch (Exception ignored) {
                            }
                        }
                    });
                });
    }

    private List<HologramBlockSpec> parseHologramBlocks(String body) {
        List<HologramBlockSpec> out = new ArrayList<>();
        try {
            JsonElement el = JsonParser.parseString(body);
            if (!el.isJsonObject()) {
                return out;
            }
            JsonObject obj = el.getAsJsonObject();
            if (!obj.has("ok") || !obj.get("ok").getAsBoolean() || !obj.has("blocks") || !obj.get("blocks").isJsonArray()) {
                return out;
            }
            JsonArray arr = obj.getAsJsonArray("blocks");
            for (JsonElement itemEl : arr) {
                if (!itemEl.isJsonObject()) {
                    continue;
                }
                JsonObject b = itemEl.getAsJsonObject();
                if (!b.has("dx") || !b.has("dy") || !b.has("dz") || !b.has("state")) {
                    continue;
                }
                out.add(new HologramBlockSpec(
                        b.get("dx").getAsInt(),
                        b.get("dy").getAsInt(),
                        b.get("dz").getAsInt(),
                        b.get("state").getAsString()
                ));
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    private BlockData resolveHologramBlockData(String rawState) {
        if (rawState == null || rawState.isBlank()) {
            return null;
        }
        try {
            return Bukkit.createBlockData(rawState);
        } catch (IllegalArgumentException ignored) {
            int bracket = rawState.indexOf('[');
            if (bracket > 0) {
                try {
                    return Bukkit.createBlockData(rawState.substring(0, bracket));
                } catch (IllegalArgumentException ignored2) {
                }
            }
            return Material.LIGHT_BLUE_STAINED_GLASS.createBlockData();
        }
    }

    private ProtectedRegion findExistingBuildingAt(Block clicked) {
        if (clicked == null || clicked.getWorld() == null) {
            return null;
        }
        ProtectedRegion best = null;
        long bestVolume = Long.MAX_VALUE;
        for (ProtectedRegion region : protectedRegions.values()) {
            if (region.id().startsWith("site-") || !region.containsStrict(clicked)) {
                continue;
            }
            long vol = (long) Math.max(1, region.maxX() - region.minX() + 1)
                    * Math.max(1, region.maxY() - region.minY() + 1)
                    * Math.max(1, region.maxZ() - region.minZ() + 1);
            if (vol < bestVolume) {
                bestVolume = vol;
                best = region;
            }
        }
        return best;
    }

    private void startUpgradePreview(Player player, ProtectedRegion region, Location clickedLoc) {
        clearPreview(player.getUniqueId());

        Location centerHint = new Location(
                clickedLoc.getWorld(),
                (region.minX() + region.maxX()) / 2.0,
                region.minY(),
                (region.minZ() + region.maxZ()) / 2.0
        );
        List<BlockDisplay> holograms = new ArrayList<>();

        BukkitRunnable runnable = new BukkitRunnable() {
            int ticks = 0;

            @Override
            public void run() {
                if (!player.isOnline() || ticks >= PREVIEW_MAX_TICKS) {
                    clearPreview(player.getUniqueId());
                    cancel();
                    return;
                }
                renderBoundingParticles(player, region.minX(), region.maxX(), region.minY(), region.maxY(), region.minZ(), region.maxZ(), region.minY(), centerHint);
                ticks += 10;
            }
        };
        runnable.runTaskTimer(this, 0L, 10L);

        PreviewState state = new PreviewState("", region.id(), null, clickedLoc, "north", "south", System.currentTimeMillis(), UUID.randomUUID(), runnable, holograms);
        activePreviews.put(player.getUniqueId(), state);
        sendConstruction(player, state, null, region, true);
        String query = "buildingId=" + URLEncoder.encode(region.id(), StandardCharsets.UTF_8)
                + "&maxBlocks=" + MAX_HOLOGRAM_BLOCKS;
        fetchAndSpawnHologram(player, state, clickedLoc.getWorld(), region.minX(), region.minY(), region.minZ(), query, UPGRADE_HOLOGRAM_GLOW);

        player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_CHIME, 0.8f, 1.45f);
        player.sendActionBar("§d✦ 全息预览升级 [" + region.name() + "] — 12秒内再次右键该建筑确认升级 (Lv+1)");
        player.sendMessage("§6[营造权杖] §d检测到已建建筑 §f" + region.name()
                + " §7(X:" + region.minX() + "~" + region.maxX() + " Y:" + region.minY() + "~" + region.maxY() + " Z:" + region.minZ() + "~" + region.maxZ()
                + ")。§a12秒内再次右键该建筑确认升级 (Lv+1)，§7如需新建请右键建筑外空地。");
    }

    private void startDemolishPreview(Player player, ProtectedRegion region, Location clickedLoc) {
        clearPreview(player.getUniqueId());
        List<BlockDisplay> holograms = new ArrayList<>();

        BukkitRunnable runnable = new BukkitRunnable() {
            int ticks = 0;

            @Override
            public void run() {
                if (!player.isOnline() || ticks >= PREVIEW_MAX_TICKS) {
                    clearPreview(player.getUniqueId());
                    cancel();
                    return;
                }
                renderDemolishParticles(player, region.minX(), region.maxX(), region.minY(), region.maxY(), region.minZ(), region.maxZ());
                ticks += 10;
            }
        };
        runnable.runTaskTimer(this, 0L, 10L);

        PreviewState state = new PreviewState("", null, region.id(), clickedLoc, "north", "south", System.currentTimeMillis(), UUID.randomUUID(), runnable, holograms);
        activePreviews.put(player.getUniqueId(), state);
        player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_CHIME, 0.9f, 0.7f);
        player.sendActionBar("§c⚠ 即将拆除 [" + region.name() + "] 并恢复草地 — 12秒内再次右键该建筑确认拆除！");
        player.sendMessage("§6[营造权杖] §c⚠ 准备拆除已建建筑 §f" + region.name()
                + " §7(X:" + region.minX() + "~" + region.maxX() + " Y:" + region.minY() + "~" + region.maxY() + " Z:" + region.minZ() + "~" + region.maxZ()
                + ")。§c12秒内再次右键该建筑将清空并恢复为草地！§7（右键空气打开菜单可取消拆除模式）");
    }

    private void renderDemolishParticles(Player player, int minX, int maxX, int minY, int maxY, int minZ, int maxZ) {
        World world = player.getWorld();
        double yBottom = minY + 0.15;
        double yTop = maxY + 0.15;
        for (int x = minX; x <= maxX; x++) {
            player.spawnParticle(Particle.FLAME, new Location(world, x + 0.5, yBottom, minZ + 0.5), 1, 0, 0, 0, 0);
            player.spawnParticle(Particle.FLAME, new Location(world, x + 0.5, yBottom, maxZ + 0.5), 1, 0, 0, 0, 0);
            player.spawnParticle(Particle.FLAME, new Location(world, x + 0.5, yTop, minZ + 0.5), 1, 0, 0, 0, 0);
            player.spawnParticle(Particle.FLAME, new Location(world, x + 0.5, yTop, maxZ + 0.5), 1, 0, 0, 0, 0);
        }
        for (int z = minZ; z <= maxZ; z++) {
            player.spawnParticle(Particle.FLAME, new Location(world, minX + 0.5, yBottom, z + 0.5), 1, 0, 0, 0, 0);
            player.spawnParticle(Particle.FLAME, new Location(world, maxX + 0.5, yBottom, z + 0.5), 1, 0, 0, 0, 0);
            player.spawnParticle(Particle.FLAME, new Location(world, minX + 0.5, yTop, z + 0.5), 1, 0, 0, 0, 0);
            player.spawnParticle(Particle.FLAME, new Location(world, maxX + 0.5, yTop, z + 0.5), 1, 0, 0, 0, 0);
        }
        int[][] corners = {{minX, minZ}, {maxX, minZ}, {minX, maxZ}, {maxX, maxZ}};
        for (int[] c : corners) {
            for (int y = minY; y <= maxY; y += 2) {
                player.spawnParticle(Particle.FLAME, new Location(world, c[0] + 0.5, y + 0.2, c[1] + 0.5), 1, 0, 0, 0, 0);
            }
        }
    }

    private static boolean isNotreDameRegion(ProtectedRegion region) {
        if (region == null) {
            return false;
        }
        String bpId = region.blueprintId() != null ? region.blueprintId().toLowerCase(Locale.ROOT) : "";
        String id = region.id() != null ? region.id().toLowerCase(Locale.ROOT) : "";
        String name = region.name() != null ? region.name().toLowerCase(Locale.ROOT) : "";
        return bpId.equals(NOTRE_DAME_ID)
                || bpId.contains("notre_dame")
                || id.contains("notre_dame")
                || name.contains("notre_dame")
                || name.contains("巴黎圣母院");
    }

    private boolean intersectsProtectedNotreDame(
            World world,
            int rawMinX,
            int rawMinY,
            int rawMinZ,
            int rawMaxX,
            int rawMaxY,
            int rawMaxZ,
            int margin
    ) {
        if (world == null) {
            return false;
        }
        int minX = Math.min(rawMinX, rawMaxX);
        int maxX = Math.max(rawMinX, rawMaxX);
        int minY = Math.min(rawMinY, rawMaxY);
        int maxY = Math.max(rawMinY, rawMaxY);
        int minZ = Math.min(rawMinZ, rawMaxZ);
        int maxZ = Math.max(rawMinZ, rawMaxZ);
        int m = Math.max(0, margin);
        String worldName = world.getName();
        for (ProtectedRegion region : protectedRegions.values()) {
            if (!isNotreDameRegion(region)) {
                continue;
            }
            if (region.world() == null || !region.world().equalsIgnoreCase(worldName)) {
                continue;
            }
            boolean overlapX = maxX >= (region.minX() - m) && minX <= (region.maxX() + m);
            boolean overlapY = maxY >= (region.minY() - m) && minY <= (region.maxY() + m);
            boolean overlapZ = maxZ >= (region.minZ() - m) && minZ <= (region.maxZ() + m);
            if (overlapX && overlapY && overlapZ) {
                return true;
            }
        }
        return false;
    }

    private void notifyNotreDameProtected(Player player, String message) {
        if (player != null && player.isOnline()) {
            player.playSound(player.getLocation(), Sound.ENTITY_VILLAGER_NO, 0.8f, 0.9f);
            player.sendActionBar("§c" + message);
            player.sendMessage("§6[营造权杖] §c" + message);
        }
    }

    private void sendDemolishBuildingAction(Player player, ProtectedRegion region, Location clickedLoc) {
        if (isNotreDameRegion(region)) {
            notifyNotreDameProtected(player, "巴黎圣母院是世界奇观，不可拆除！");
            return;
        }
        World initialWorld = clickedLoc != null && clickedLoc.getWorld() != null
                ? clickedLoc.getWorld()
                : Bukkit.getWorld(region.world());
        if (initialWorld == null) {
            if (player != null && player.isOnline()) {
                player.playSound(player.getLocation(), Sound.ENTITY_VILLAGER_NO, 0.8f, 0.9f);
                player.sendMessage("§c[营造权杖] 拆除「" + region.name() + "」失败：目标世界「" + region.world() + "」未加载，已中止拆除。");
            }
            return;
        }
        if (intersectsProtectedNotreDame(
                initialWorld,
                region.minX(), region.minY(), region.minZ(),
                region.maxX(), region.maxY(), region.maxZ(),
                NOTRE_DAME_ADJACENCY_MARGIN)) {
            notifyNotreDameProtected(player, "该建筑紧邻巴黎圣母院保护区，为防止拆除波及世界奇观已拦截！");
            return;
        }
        String pending = completedDemolitions.get(region.id());
        if (pending != null) {
            sendDemolitionReceipt(player, region, pending, null);
            return;
        }
        if (!runningDemolitions.add(region.id())) {
            player.sendMessage("§e正在拆除，请等待回执。");
            return;
        }
        JsonObject payload = new JsonObject();
        payload.addProperty("action", "demolish_building");
        payload.addProperty("buildingId", region.id());
        payload.addProperty("world", initialWorld.getName());
        requestWand(payload, (result, error) -> {
            if (error != null) {
                runningDemolitions.remove(region.id());
                player.sendMessage("§c拆除未执行：" + error);
                return;
            }
            try {
                String operation = UUID.fromString(result.get("operationId").getAsString()).toString();
                if (!region.id().equals(result.get("buildingId").getAsString())
                        || !region.world().equals(result.get("world").getAsString())) throw new IllegalArgumentException();
                JsonObject b = result.getAsJsonObject("bounds");
                if (region.minX() != b.get("minX").getAsInt() || region.maxX() != b.get("maxX").getAsInt()
                        || region.minY() != b.get("minY").getAsInt() || region.maxY() != b.get("maxY").getAsInt()
                        || region.minZ() != b.get("minZ").getAsInt() || region.maxZ() != b.get("maxZ").getAsInt()) {
                    sendDemolitionReceipt(player, region, operation, "名册边界与预览不符。");
                    return;
                }
                demolishAreaToGrass(player, initialWorld, region, operation, b.get("grassY").getAsInt());
            } catch (RuntimeException invalid) {
                runningDemolitions.remove(region.id());
                player.sendMessage("§c拆除回执无效，未修改世界。");
            }
        });
    }

    private void demolishAreaToGrass(Player player, World world, ProtectedRegion region, String operation, int grassY) {
        // Full read-only pass first. Recheck each cell immediately before changing it.
        new BukkitRunnable() {
            int x = region.minX(), y = region.maxY(), z = region.minZ();
            boolean writing = false;

            @Override public void run() {
                try {
                    if (Bukkit.getWorld(world.getUID()) != world || !region.equals(protectedRegions.get(region.id()))
                            || intersectsProtectedNotreDame(world, region.minX(), region.minY(), region.minZ(),
                                region.maxX(), region.maxY(), region.maxZ(), NOTRE_DAME_ADJACENCY_MARGIN)) {
                        throw new IllegalStateException("世界已卸载或保护区发生变化。");
                    }
                    for (int budget = 2500; budget > 0; budget--) {
                        String xyz = "(" + x + "," + y + "," + z + ")";
                        if (!world.isChunkLoaded(x >> 4, z >> 4)) throw new IllegalStateException("区块未加载 " + xyz);
                        Block block = world.getBlockAt(x,y,z);
                        if (block.getState() instanceof InventoryHolder holder && !holder.getInventory().isEmpty()) {
                            throw new IllegalStateException("请先取回非空容器物品 " + xyz);
                        }
                        if (writing) {
                            Material target = y > grassY ? Material.AIR : y == grassY ? Material.GRASS_BLOCK : Material.DIRT;
                            if (block.getType() != target) block.setType(target, false);
                            if (block.getType() != target) throw new IllegalStateException("方块修改失败 " + xyz);
                        }
                        if (++z <= region.maxZ()) continue;
                        z = region.minZ();
                        if (++x <= region.maxX()) continue;
                        x = region.minX();
                        if (--y >= region.minY()) continue;
                        if (!writing) {
                            writing = true;
                            y = region.maxY();
                            continue;
                        }
                        // No item sweep: setType(..., false) produces no building drops.
                        cancel();
                        completedDemolitions.put(region.id(), operation);
                        saveProtectedRegions(true);
                        sendDemolitionReceipt(player, region, operation, null);
                        return;
                    }
                } catch (RuntimeException failure) {
                    cancel();
                    sendDemolitionReceipt(player, region, operation, "拆除中断：" + failure.getMessage());
                }
            }
        }.runTaskTimer(this, 0L, 1L);
    }

    private void sendDemolitionReceipt(Player player, ProtectedRegion region, String operation, String failure) {
        JsonObject receipt = new JsonObject();
        receipt.addProperty("action", "demolition_receipt");
        receipt.addProperty("operationId", operation);
        receipt.addProperty("buildingId", region.id());
        receipt.addProperty("world", region.world());
        receipt.addProperty("completed", failure == null);
        receipt.addProperty("message", failure);
        requestWand(receipt, (result, error) -> {
            runningDemolitions.remove(region.id());
            if (failure != null) {
                player.sendMessage("§c" + failure);
                return;
            }
            if (error != null || !operation.equals(result.get("operationId").getAsString())
                    || !result.get("completed").getAsBoolean()) {
                player.sendMessage("§e地形已处理，保护区保留。请重新确认拆除以补交回执。");
                return;
            }
            if (!completedDemolitions.remove(region.id(), operation)) return;
            protectedRegions.remove(region.id());
            if (removeShopBuildingsForDemolishedRegion(region) > 0) saveShopBuildings(true);
            saveProtectedRegions(true);
            player.sendMessage("§a已拆除「" + region.name() + "」，名册与保护区已同步。");
        });
    }

    private void renderBoundingParticles(Player player, int minX, int maxX, int minY, int maxY, int minZ, int maxZ, int surfaceY, Location entrance) {
        World world = player.getWorld();
        double yGround = surfaceY + 0.15;
        double yTop = maxY + 0.15;

        // 4 ground-level edges along X and Z at surfaceY + 0.15 (clear even for basement buildings)
        for (int x = minX; x <= maxX; x++) {
            player.spawnParticle(Particle.END_ROD, new Location(world, x + 0.5, yGround, minZ + 0.5), 1, 0, 0, 0, 0);
            player.spawnParticle(Particle.END_ROD, new Location(world, x + 0.5, yGround, maxZ + 0.5), 1, 0, 0, 0, 0);
        }
        for (int z = minZ; z <= maxZ; z++) {
            player.spawnParticle(Particle.END_ROD, new Location(world, minX + 0.5, yGround, z + 0.5), 1, 0, 0, 0, 0);
            player.spawnParticle(Particle.END_ROD, new Location(world, maxX + 0.5, yGround, z + 0.5), 1, 0, 0, 0, 0);
        }

        // 4 vertical corner pillars from minY to maxY
        int[][] corners = {{minX, minZ}, {maxX, minZ}, {minX, maxZ}, {maxX, maxZ}};
        for (int[] c : corners) {
            for (int y = minY; y <= maxY; y++) {
                player.spawnParticle(Particle.END_ROD, new Location(world, c[0] + 0.5, y + 0.2, c[1] + 0.5), 1, 0, 0, 0, 0);
            }
            // Top corners hint
            player.spawnParticle(Particle.END_ROD, new Location(world, c[0] + 0.5, yTop, c[1] + 0.5), 1, 0, 0, 0, 0);
        }

        // Entrance indicator
        player.spawnParticle(Particle.HAPPY_VILLAGER, entrance.clone().add(0.5, 1.0, 0.5), 4, 0.25, 0.3, 0.25, 0.01);
    }

    private static int cardinalToIndex(String facing) {
        if (facing == null) {
            return 0;
        }
        return switch (facing.trim().toLowerCase(Locale.ROOT)) {
            case "east", "1" -> 1;
            case "south", "2" -> 2;
            case "west", "3" -> 3;
            default -> 0;
        };
    }

    private static String oppositeCardinal(String facing) {
        if (facing == null) {
            return "south";
        }
        return switch (facing.trim().toLowerCase(Locale.ROOT)) {
            case "north", "0" -> "south";
            case "south", "2" -> "north";
            case "east", "1" -> "west";
            case "west", "3" -> "east";
            default -> "south";
        };
    }

    private int[] computeBoundingBox(Location clickedAbove, BlueprintSummary bp, String lookDir, String doorFacing) {
        int ax = clickedAbove.getBlockX();
        int ay = clickedAbove.getBlockY();
        int az = clickedAbove.getBlockZ();
        int srcOri = ((bp.orientation % 4) + 4) % 4;
        int dstOri = cardinalToIndex(doorFacing);
        int steps = ((dstOri - srcOri) % 4 + 4) % 4;
        int rotW = (steps % 2 == 1) ? bp.depth : bp.width;
        int rotD = (steps % 2 == 1) ? bp.width : bp.depth;
        int minX, maxX, minZ, maxZ;
        switch (lookDir) {
            case "north" -> { // player looking -Z
                minX = ax - rotW / 2;
                maxX = minX + rotW - 1;
                maxZ = az - 1;
                minZ = maxZ - rotD + 1;
            }
            case "south" -> { // player looking +Z
                minX = ax - rotW / 2;
                maxX = minX + rotW - 1;
                minZ = az + 1;
                maxZ = minZ + rotD - 1;
            }
            case "east" -> { // player looking +X
                minX = ax + 1;
                maxX = minX + rotW - 1;
                minZ = az - rotD / 2;
                maxZ = minZ + rotD - 1;
            }
            default -> { // west (-X)
                maxX = ax - 1;
                minX = maxX - rotW + 1;
                minZ = az - rotD / 2;
                maxZ = minZ + rotD - 1;
            }
        }
        int yOffset = Math.min(0, bp.groundLevel);
        int minY = ay + yOffset;
        int maxY = minY + Math.max(1, bp.height) - 1;
        return new int[]{minX, maxX, minY, maxY, minZ, maxZ};
    }

    private Location computeEntrance(Location anchor, String facing) {
        int ax = anchor.getBlockX();
        int ay = anchor.getBlockY();
        int az = anchor.getBlockZ();
        return switch (facing) {
            case "north" -> new Location(anchor.getWorld(), ax, ay, az - 1);
            case "south" -> new Location(anchor.getWorld(), ax, ay, az + 1);
            case "east" -> new Location(anchor.getWorld(), ax + 1, ay, az);
            default -> new Location(anchor.getWorld(), ax - 1, ay, az);
        };
    }

    private void openCatalogGui(Player player) {
        long now = System.currentTimeMillis();
        if (now - catalogFetchedAtMs <= CATALOG_CACHE_TTL_MS && !cachedCatalog.isEmpty()) {
            renderGuiOnMainThread(player, cachedCatalog);
            return;
        }

        player.sendActionBar("§7正在加载村庄蓝图目录...");
        HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(botBaseUrl + "/wand/catalog"))
                .timeout(Duration.ofSeconds(3))
                .GET()
                .build();

        httpClient.sendAsync(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8))
                .whenComplete((resp, err) -> {
                    List<BlueprintSummary> resolved = cachedCatalog;
                    if (err == null && resp != null && resp.statusCode() >= 200 && resp.statusCode() < 300) {
                        List<BlueprintSummary> parsed = parseCatalogResponse(resp.body());
                        if (!parsed.isEmpty()) {
                            cachedCatalog = parsed;
                            catalogFetchedAtMs = System.currentTimeMillis();
                            resolved = parsed;
                        }
                    }
                    if (!isEnabled()) {
                        return;
                    }
                    final List<BlueprintSummary> finalList = resolved;
                    Bukkit.getScheduler().runTask(this, () -> {
                        if (isEnabled() && player.isOnline()) {
                            renderGuiOnMainThread(player, finalList);
                        }
                    });
                });
    }

    private void renderGuiOnMainThread(Player player, List<BlueprintSummary> catalog) {
        int totalPages = Math.max(1, (int) Math.ceil(catalog.size() / (double) GUI_PAGE_SIZE));
        int page = Math.max(0, Math.min(totalPages - 1, playerGuiPages.getOrDefault(player.getUniqueId(), 0)));
        playerGuiPages.put(player.getUniqueId(), page);

        String title = totalPages > 1 ? (GUI_TITLE + " (" + (page + 1) + "/" + totalPages + ")") : GUI_TITLE;
        Inventory inv = Bukkit.createInventory(new WandGuiHolder(), 54, title);
        String currentSelected = getSelectedBlueprintFromInventory(player);
        playerGuiLayouts.put(player.getUniqueId(), new ArrayList<>(catalog));

        int startIdx = page * GUI_PAGE_SIZE;
        int endIdx = Math.min(catalog.size(), startIdx + GUI_PAGE_SIZE);
        for (int i = startIdx; i < endIdx; i++) {
            int slotIdx = i - startIdx;
            BlueprintSummary bp = catalog.get(i);
            Material iconMat = Material.matchMaterial(bp.icon);
            if (iconMat == null || !iconMat.isItem()) {
                iconMat = Material.OAK_PLANKS;
            }
            ItemStack card = new ItemStack(iconMat);
            ItemMeta meta = card.getItemMeta();
            if (meta != null) {
                boolean isSelected = bp.id.equals(currentSelected);
                meta.setDisplayName((isSelected ? "§a✔ " : "§e") + bp.name);
                List<String> lore = new ArrayList<>();
                lore.add("§7ID: §f" + bp.id);
                String catText = (bp.category != null && !bp.category.isBlank()) ? (" §7| 分类: §f" + bp.category) : "";
                lore.add("§7文化: §b" + bp.culture + catText + " §7| 等级数: §f" + bp.levelsCount);
                lore.add("§7尺寸: §f" + bp.width + " x " + bp.height + " x " + bp.depth);
                if (bp.groundLevel < -1) {
                    lore.add("§7含地下室结构 §8(ground_level=" + bp.groundLevel + ")");
                }
                String rate = getShopRateDescription(bp.id);
                if (!rate.isBlank()) {
                    lore.add("§6✦ 屋箱定时补货: §f" + rate);
                }
                lore.add(isSelected ? "§a▶ 当前已选中" : "§7点击选择此蓝图");
                meta.setLore(lore);
                if (isSelected) {
                    meta.addEnchant(Enchantment.UNBREAKING, 1, true);
                    meta.addItemFlags(ItemFlag.HIDE_ENCHANTS);
                }
                card.setItemMeta(meta);
            }
            inv.setItem(slotIdx, card);
        }

        ItemStack filler = makeToolbarItem(Material.GRAY_STAINED_GLASS_PANE, "§8 ", List.of());
        for (int s = 45; s < 54; s++) {
            inv.setItem(s, filler);
        }
        if (page > 0) {
            inv.setItem(45, makeToolbarItem(Material.ARROW, "§e◀ 上一页 (" + page + "/" + totalPages + ")", List.of("§7点击返回上一页蓝图")));
        } else {
            inv.setItem(45, makeToolbarItem(Material.PAPER, "§f第 " + (page + 1) + " / " + totalPages + " 页", List.of("§7共 §e" + catalog.size() + " §7张村庄蓝图")));
        }
        inv.setItem(46, makeToolbarItem(Material.EMERALD_BLOCK, "§a▶ 新建选址说明", List.of("§7持权杖右键地面预览，12秒内再次右键确认")));
        inv.setItem(47, makeToolbarItem(Material.BRICKS, "§e🧱 领取千年村庄古建方块样品包", List.of("§7获得 5 种经典千年村庄原生建材 x16", "§7含诺曼木筋墙、茅草、拜占庭马赛克、和风纸格墙")));
        inv.setItem(48, makeToolbarItem(Material.NETHER_STAR, "§b▲ 指定建筑升级说明", List.of("§7持权杖右键指定建筑预览，12秒内再次右键确认")));
        inv.setItem(49, makeToolbarItem(Material.CLOCK, "§e⏸ 暂停 / 继续 / 停止施工", List.of("§a• 左键: §7暂停或继续当前建造任务", "§c• 右键: §7彻底停止当前施工（保留已建方块）")));
        inv.setItem(50, makeToolbarItem(Material.BOOK, "§d📊 查看当前建造进度与村庄建筑名册", List.of("§7查询当前工程进度与村庄名册")));
        inv.setItem(51, makeToolbarItem(Material.COOKED_BEEF, "§6🍲 让猫猫送一份千年村庄特色美食", List.of("§7让猫猫挑选千年村庄名菜并亲手送到你身边")));
        boolean demolishOn = demolishModePlayers.contains(player.getUniqueId());
        ItemStack demolishBtn = makeToolbarItem(
                demolishOn ? Material.REDSTONE_BLOCK : Material.TNT,
                demolishOn ? "§c💣 拆除建筑模式：已开启（点击关闭）" : "§c💣 拆除已建建筑模式（还原草地）",
                demolishOn
                        ? List.of("§c▶ 当前处于拆除模式！", "§7对着已建成建筑右键两次即可清空并还原草地", "§a点击此处关闭拆除模式")
                        : List.of("§7开启后对着已建成建筑右键两次", "§7可直接清空该建筑并把地面还原为草地", "§8（同步移除保护区与建筑记录，拆完自动关闭）")
        );
        if (demolishOn) {
            ItemMeta dMeta = demolishBtn.getItemMeta();
            if (dMeta != null) {
                dMeta.addEnchant(Enchantment.UNBREAKING, 1, true);
                dMeta.addItemFlags(ItemFlag.HIDE_ENCHANTS);
                demolishBtn.setItemMeta(dMeta);
            }
        }
        inv.setItem(52, demolishBtn);
        if ((page + 1) * GUI_PAGE_SIZE < catalog.size()) {
            inv.setItem(53, makeToolbarItem(Material.ARROW, "§e下一页 ▶ (" + (page + 2) + "/" + totalPages + ")", List.of("§7点击查看更多村庄蓝图")));
        } else {
            inv.setItem(53, makeToolbarItem(Material.COMPASS, "§b🔄 刷新蓝图目录", List.of("§7向猫猫 Bot 重新拉取最新蓝图目录")));
        }

        player.openInventory(inv);
    }

    private ItemStack makeToolbarItem(Material mat, String name, List<String> lore) {
        ItemStack stack = new ItemStack(mat);
        ItemMeta meta = stack.getItemMeta();
        if (meta != null) {
            meta.setDisplayName(name);
            if (!lore.isEmpty()) {
                meta.setLore(lore);
            }
            stack.setItemMeta(meta);
        }
        return stack;
    }

    private void sendConstruction(Player player, PreviewState state, BlueprintSummary bp, ProtectedRegion region, boolean preview) {
        Location clicked = state.anchor();
        World world = clicked.getWorld();
        boolean marvel = NOTRE_DAME_ID.equals(state.blueprintId());
        if (world == null || world != player.getWorld() || world.getEnvironment() != World.Environment.NORMAL) {
            notreDameConfirmPending = false;
            player.sendMessage("§c请在主世界选址。");
            return;
        }
        int[] box = region == null ? computeBoundingBox(clicked, bp, state.lookDir(), state.doorFacing())
                : new int[]{region.minX(),region.maxX(),region.minY(),region.maxY(),region.minZ(),region.maxZ()};
        JsonObject payload = new JsonObject();
        payload.addProperty("action", region != null ? "upgrade_building" : marvel ? "build_marvel" : "build_new");
        payload.addProperty("player", player.getName());
        payload.addProperty("previewId", state.previewId().toString());
        payload.addProperty("previewAt", state.timestampMs());
        payload.addProperty("wandAuthorized", true);
        payload.addProperty("marvelWandAuthorized", marvel);
        payload.addProperty("world", world.getName());
        if (region != null) payload.addProperty("buildingId", region.id());
        else {
            payload.addProperty("blueprintId", bp.id());
            payload.addProperty("lookDir", state.lookDir());
            payload.addProperty("facing", state.doorFacing());
        }
        payload.add("clickedPos", position(clicked.getBlockX(), clicked.getBlockY(), clicked.getBlockZ()));
        payload.add("anchor", position(box[0], box[2], box[4]));
        JsonObject bounds = new JsonObject();
        String[] keys = {"minX","maxX","minY","maxY","minZ","maxZ"};
        for (int i = 0; i < keys.length; i++) bounds.addProperty(keys[i], box[i]);
        payload.add("box", bounds);
        if (preview) payload.addProperty("previewOnly", true);
        requestWand(payload, (result, error) -> {
            if (marvel && !preview) notreDameConfirmPending = false;
            if (preview && activePreviews.get(player.getUniqueId()) != state) return;
            if (error != null) {
                if (preview) clearPreview(player.getUniqueId());
                player.sendMessage("§c[营造权杖] " + error);
                return;
            }
            if (preview) return;
            String jobId = result.has("jobId") ? result.get("jobId").getAsString() : "";
            if (!result.has("accepted") || !result.get("accepted").getAsBoolean()
                    || !jobId.matches("[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}") || !result.has("previewId")
                    || !state.previewId().toString().equals(result.get("previewId").getAsString())) {
                player.sendMessage("§c施工受理回执无效，请检查施工进度。");
                return;
            }
            if (marvel && jobId.equals(cancelledMarvelId)) return;
            if (marvel && !notreDameWandConsumed) {
                notreDameJobId = jobId;
                notreDameWandGrantedTo = player.getName();
                notreDameWandConsumed = true;
                notreDameBuiltAt = Instant.now().toString();
                notreDameAnchor = box[0] + "," + box[2] + "," + box[4];
                saveMilestones(true);
                if (player.isOnline()) {
                    removeAllNotreDameWands(player);
                    player.playSound(player.getLocation(), Sound.UI_TOAST_CHALLENGE_COMPLETE, 1f, 1f);
                    player.sendTitle("§6✦ 巴黎圣母院 · 奇观奠基 ✦", "§f唯一权杖已化作圣光消散", 10, 70, 20);
                }
            }
            if (player.isOnline()) player.sendMessage("§a" + result.get("message").getAsString());
        });
    }

    private JsonObject position(int x, int y, int z) {
        JsonObject p = new JsonObject();
        p.addProperty("x", x);
        p.addProperty("y", y);
        p.addProperty("z", z);
        return p;
    }

    private void sendSimpleAction(Player player, String actionName, String blueprintId) {
        JsonObject payload = new JsonObject();
        payload.addProperty("action", actionName);
        payload.addProperty("player", player.getName());
        payload.addProperty("blueprintId", blueprintId);
        Location loc = player.getLocation();
        JsonObject anchorObj = new JsonObject();
        anchorObj.addProperty("x", loc.getBlockX());
        anchorObj.addProperty("y", loc.getBlockY());
        anchorObj.addProperty("z", loc.getBlockZ());
        payload.add("anchor", anchorObj);
        payload.addProperty("facing", yawToCardinal(loc.getYaw()));
        requestWand(payload, (result, error) -> player.sendMessage(error != null
                ? "§c" + error : "§a" + extractMessage(result.toString(), 200)));
    }

    private void requestWand(JsonObject payload, java.util.function.BiConsumer<JsonObject, String> callback) {
        HttpRequest req = HttpRequest.newBuilder(URI.create(botBaseUrl + "/wand/action"))
                .timeout(Duration.ofSeconds(10))
                .header("Content-Type", "application/json; charset=utf-8")
                .POST(HttpRequest.BodyPublishers.ofString(gson.toJson(payload), StandardCharsets.UTF_8)).build();
        httpClient.sendAsync(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8)).whenComplete((resp, err) -> {
            if (!isEnabled()) return;
            Bukkit.getScheduler().runTask(this, () -> {
                if (err != null || resp == null) {
                    callback.accept(null, "未收到猫猫回执，请检查任务状态。");
                    return;
                }
                JsonObject result;
                try {
                    result = JsonParser.parseString(resp.body()).getAsJsonObject();
                    if (resp.statusCode() != 200 || !result.get("ok").getAsBoolean()) {
                        callback.accept(null, extractMessage(resp.body(), resp.statusCode()));
                        return;
                    }
                } catch (Exception invalid) {
                    callback.accept(null, "猫猫回执格式错误。");
                    return;
                }
                callback.accept(result, null);
            });
        });
    }

    private String extractMessage(String body, int statusCode) {
        try {
            JsonElement el = JsonParser.parseString(body);
            if (el.isJsonObject()) {
                JsonObject obj = el.getAsJsonObject();
                if (obj.has("message")) {
                    return obj.get("message").getAsString();
                }
                if (obj.has("reply")) {
                    return obj.get("reply").getAsString();
                }
                if (obj.has("error")) {
                    return obj.get("error").getAsString();
                }
            }
        } catch (Exception ignored) {
        }
        return body == null || body.isBlank() ? ("HTTP " + statusCode) : body;
    }

    private List<BlueprintSummary> parseCatalogResponse(String body) {
        List<BlueprintSummary> out = new ArrayList<>();
        try {
            JsonElement root = JsonParser.parseString(body);
            JsonArray arr = null;
            if (root.isJsonArray()) {
                arr = root.getAsJsonArray();
            } else if (root.isJsonObject()
                    && hasNonNull(root.getAsJsonObject(), "blueprints")
                    && root.getAsJsonObject().get("blueprints").isJsonArray()) {
                arr = root.getAsJsonObject().getAsJsonArray("blueprints");
            }
            if (arr == null) {
                return out;
            }
            for (JsonElement el : arr) {
                if (!el.isJsonObject()) {
                    continue;
                }
                try {
                    JsonObject o = el.getAsJsonObject();
                    String id = hasNonNull(o, "id") ? o.get("id").getAsString() : "";
                    String name = hasNonNull(o, "name") ? o.get("name").getAsString() : id;
                    String culture = hasNonNull(o, "culture") ? o.get("culture").getAsString() : "norman";
                    String icon = hasNonNull(o, "icon") ? o.get("icon").getAsString() : "OAK_PLANKS";
                    int w = hasNonNull(o, "width") ? o.get("width").getAsInt() : 9;
                    int h = hasNonNull(o, "height") ? o.get("height").getAsInt() : 7;
                    int d = hasNonNull(o, "depth") ? o.get("depth").getAsInt() : 9;
                    int ori = hasNonNull(o, "building_orientation")
                            ? o.get("building_orientation").getAsInt()
                            : (hasNonNull(o, "orientation") ? o.get("orientation").getAsInt() : 0);
                    int groundLevel = hasNonNull(o, "ground_level") ? o.get("ground_level").getAsInt() : -1;
                    String category = hasNonNull(o, "category") ? o.get("category").getAsString() : "";
                    String shop = hasNonNull(o, "shop") ? o.get("shop").getAsString() : "";
                    String shopSummary = hasNonNull(o, "shopSummary") ? o.get("shopSummary").getAsString() : "";
                    int levels = hasNonNull(o, "levels") && o.get("levels").isJsonArray()
                            ? o.getAsJsonArray("levels").size()
                            : (hasNonNull(o, "levelsCount") ? o.get("levelsCount").getAsInt() : 1);
                    if (!id.isEmpty()) {
                        out.add(new BlueprintSummary(id, name, culture, icon, w, h, d, levels, ori, groundLevel, category, shop, shopSummary));
                    }
                } catch (Exception entryEx) {
                    getLogger().warning("Skipping malformed catalog blueprint entry: " + entryEx.getMessage());
                }
            }
        } catch (Exception ignored) {
        }
        return out;
    }

    private void giveWandIfMissing(Player player, boolean notifyIfExists) {
        for (ItemStack item : player.getInventory().getContents()) {
            if (isVillageWand(item)) {
                if (notifyIfExists) {
                    player.sendMessage("§6[营造权杖] §e你背包里已经有营造权杖啦！右键地面预览，潜行右键打开菜单。");
                }
                return;
            }
        }
        ItemStack wand = createWandItem("norman_lumberman");
        Map<Integer, ItemStack> leftover = player.getInventory().addItem(wand);
        if (!leftover.isEmpty()) {
            player.getWorld().dropItemNaturally(player.getLocation(), wand);
        }
        player.sendMessage("§6[营造权杖] §a已发放 §6✦ 千年村庄·营造权杖 ✦§a！右键地面全息预览，12秒内再右键确认开工；潜行右键打开蓝图菜单。");
    }

    private ItemStack createWandItem(String selectedBlueprintId) {
        Material mat = Material.matchMaterial("BREEZE_ROD");
        if (mat == null) {
            mat = Material.BLAZE_ROD;
        }
        ItemStack stack = new ItemStack(mat);
        BlueprintSummary bp = findBlueprint(selectedBlueprintId);
        applyWandMeta(stack, bp);
        return stack;
    }

    private void applyWandMeta(ItemStack stack, BlueprintSummary bp) {
        ItemMeta meta = stack.getItemMeta();
        if (meta == null || bp == null) {
            return;
        }
        meta.setDisplayName(WAND_DISPLAY_NAME);
        meta.addEnchant(Enchantment.UNBREAKING, 1, true);
        meta.addItemFlags(ItemFlag.HIDE_ENCHANTS);
        meta.setLore(List.of(
                "§7当前蓝图: §e" + bp.name + " §8(" + bp.id + ")",
                "§a• 右键地面: §f3D 全息预览建筑，12秒内再右键确认开工",
                "§b• 潜行+右键 / 对空右键: §f打开蓝图与施工总览菜单",
                "§d• 右键已建成建筑: §f触发建筑升级 (Lv+1)"
        ));
        PersistentDataContainer pdc = meta.getPersistentDataContainer();
        pdc.set(wandKey, PersistentDataType.BYTE, (byte) 1);
        pdc.set(blueprintKey, PersistentDataType.STRING, bp.id);
        stack.setItemMeta(meta);
    }

    private boolean isVillageWand(ItemStack item) {
        if (item == null || item.getType() == Material.AIR || !item.hasItemMeta()) {
            return false;
        }
        ItemMeta meta = item.getItemMeta();
        if (meta == null) {
            return false;
        }
        Byte flag = meta.getPersistentDataContainer().get(wandKey, PersistentDataType.BYTE);
        return flag != null && flag == (byte) 1;
    }

    private String getSelectedBlueprintId(ItemStack item) {
        if (item == null || !item.hasItemMeta()) return "";
        ItemMeta meta = item.getItemMeta();
        if (meta == null) return "";
        String val = meta.getPersistentDataContainer().get(blueprintKey, PersistentDataType.STRING);
        return (val != null && !val.isBlank()) ? val : "";
    }

    private String getSelectedBlueprintFromInventory(Player player) {
        ItemStack main = player.getInventory().getItemInMainHand();
        if (isVillageWand(main)) {
            return getSelectedBlueprintId(main);
        }
        for (ItemStack item : player.getInventory().getContents()) {
            if (isVillageWand(item)) {
                return getSelectedBlueprintId(item);
            }
        }
        return "norman_lumberman";
    }

    private void updateHeldWandBlueprint(Player player, BlueprintSummary bp) {
        ItemStack main = player.getInventory().getItemInMainHand();
        if (isVillageWand(main)) {
            applyWandMeta(main, bp);
            return;
        }
        ItemStack[] contents = player.getInventory().getContents();
        for (int i = 0; i < contents.length; i++) {
            ItemStack item = contents[i];
            if (isVillageWand(item)) {
                applyWandMeta(item, bp);
                player.getInventory().setItem(i, item);
                return;
            }
        }
    }

    private BlueprintSummary findBlueprint(String id) {
        if (id == null || id.isBlank()) {
            return null;
        }
        for (BlueprintSummary bp : cachedCatalog) {
            if (bp.id.equals(id)) {
                return bp;
            }
        }
        return null;
    }

    private static String yawToCardinal(float yaw) {
        float rot = ((yaw % 360.0f) + 360.0f) % 360.0f;
        if (rot >= 315.0f || rot < 45.0f) {
            return "south";
        }
        if (rot < 135.0f) {
            return "west";
        }
        if (rot < 225.0f) {
            return "north";
        }
        return "east";
    }

    private static List<BlueprintSummary> defaultCatalog() {
        return List.of(
                new BlueprintSummary("norman_lumberman", "诺曼樵夫小屋", "norman", "IRON_AXE", 10, 8, 8, 5, 1, -1, "houses", "lumberman", "装饰方块类 64个/小时 (橡木/白桦/云杉原木)"),
                new BlueprintSummary("norman_carpenter", "诺曼木匠木筋房", "norman", "CRAFTING_TABLE", 15, 10, 15, 5, 2, -1, "houses", "carpenter", "装饰方块类 64个/小时 (诺曼木筋墙/橡木板)"),
                new BlueprintSummary("norman_forge", "诺曼铁匠工坊", "norman", "ANVIL", 10, 10, 13, 5, 3, -1, "houses", "forge", "工具类 1-2个/小时 (诺曼铁斧/镐/铲/锄)"),
                new BlueprintSummary("norman_guardhouse", "诺曼卫兵塔楼", "norman", "SHIELD", 8, 12, 9, 3, 2, -1, "houses", "guardhouse", "装饰方块类 64个/小时 (石砖/圆石)"),
                new BlueprintSummary("norman_watchtower", "诺曼瞭望哨塔", "norman", "TORCH", 9, 14, 9, 3, 3, -1, "extra", "", ""),
                new BlueprintSummary("norman_fountain", "诺曼广场喷泉", "norman", "WATER_BUCKET", 7, 4, 7, 3, 0, -1, "extra", "", ""),
                new BlueprintSummary("norman_farm", "诺曼农庄小屋", "norman", "WHEAT", 14, 8, 19, 3, 1, -1, "houses", "farm", "食物类 6-10个/小时 (面包/烤马铃薯/胡萝卜)"),
                new BlueprintSummary("japanese_peasant", "和风农家町屋", "japanese", "BAMBOO", 12, 8, 11, 5, 0, -1, "houses", "peasant", getShopRateDescription("japanese_peasant")),
                new BlueprintSummary("japanese_lookout", "和风木造望楼", "japanese", "LANTERN", 17, 9, 13, 3, 0, -1, "houses", "lookout", getShopRateDescription("japanese_lookout")),
                new BlueprintSummary("byzantine_architect", "拜占庭建筑师邸宅", "byzantines", "BRICKS", 11, 11, 10, 5, 2, -1, "houses", "architect", getShopRateDescription("byzantine_architect")),
                new BlueprintSummary("mayan_house", "玛雅石雕民居", "mayan", "MOSSY_STONE_BRICKS", 8, 6, 11, 3, 2, -1, "houses", "", ""),
                new BlueprintSummary("byzantine_taverna", "拜占庭马赛克酒馆", "byzantines", "CHEST", 19, 9, 22, 5, 3, -1, "houses", "taverna", getShopRateDescription("byzantine_taverna")),
                new BlueprintSummary("indian_sculptor", "拉杰普特雕花白砖工坊", "indian", "CHISELED_SANDSTONE", 10, 8, 10, 2, 2, -1, "houses", "sculptor", getShopRateDescription("indian_sculptor")),
                new BlueprintSummary("norman_small_house", "诺曼温馨小宅", "norman", "OAK_DOOR", 5, 8, 9, 1, 2, -1, "residential", "", ""),
                new BlueprintSummary("norman_large_house", "诺曼市民大房子", "norman", "DARK_OAK_DOOR", 10, 15, 12, 1, 2, -7, "residential", "", ""),
                new BlueprintSummary("norman_estate", "诺曼贵族大庄园", "norman", "GOLD_BLOCK", 18, 25, 18, 1, 1, -11, "residential", "", ""),
                new BlueprintSummary("norman_gift_house", "诺曼花园赠屋", "norman", "FLOWER_POT", 11, 8, 8, 1, 2, -1, "residential", "", ""),
                new BlueprintSummary("norman_manor", "诺曼领主庄园", "norman", "BELL", 35, 21, 25, 5, 2, -9, "residential", "townhall", "装饰方块类 64个/小时 (木筋墙/茅草/夯土墙)"),
                new BlueprintSummary("norman_presbytery", "诺曼教区住宅", "norman", "BOOKSHELF", 8, 7, 9, 3, 2, -1, "residential", "", ""),
                new BlueprintSummary("norman_inn", "诺曼乡村旅馆", "norman", "RED_BED", 12, 14, 7, 5, 2, -1, "residential", "inn", "食物类 6-10个/小时 (慢炖牛肚/煎血肠/苹果酒)"),
                new BlueprintSummary("norman_guesthouse", "诺曼驿站客栈", "norman", "LANTERN", 7, 8, 6, 4, 0, -1, "residential", "inn", "食物类 6-10个/小时 (慢炖牛肚/煎血肠/苹果酒)"),
                new BlueprintSummary("norman_armoury", "诺曼军械盔甲铺", "norman", "IRON_CHESTPLATE", 7, 9, 13, 4, 2, -1, "shop", "armoury", "工具装备类 1-2个/小时 (诺曼骑士剑/长弓/盔甲)"),
                new BlueprintSummary("norman_bakery", "诺曼石炉面包房", "norman", "BREAD", 12, 11, 8, 4, 2, -1, "shop", "bakery", "食物类 6-10个/小时 (诺曼烘烤面包)"),
                new BlueprintSummary("norman_tavern", "诺曼苹果酒馆", "norman", "HONEY_BOTTLE", 9, 11, 12, 5, 2, -1, "shop", "tavern", "食物类 6-10个/小时 (鲜酿苹果酒/卡尔瓦多斯)"),
                new BlueprintSummary("norman_cattlefarm", "诺曼牧牛庄园", "norman", "COOKED_BEEF", 23, 11, 16, 5, 3, -1, "shop", "cattlefarm", "食物类 6-10个/小时 (诺曼慢炖牛肚/牛排)"),
                new BlueprintSummary("norman_pigfarm", "诺曼养猪农舍", "norman", "COOKED_PORKCHOP", 12, 10, 18, 5, 2, -1, "shop", "pigfarm", "食物类 6-10个/小时 (诺曼传统煎血肠/猪排)"),
                new BlueprintSummary("norman_orchard", "诺曼苹果酒庄", "norman", "APPLE", 19, 8, 23, 5, 0, -1, "shop", "orchard", "食物类 6-10个/小时 (鲜酿苹果酒/苹果)"),
                new BlueprintSummary("norman_weaver", "诺曼织布坊", "norman", "RED_CARPET", 10, 9, 14, 5, 2, -1, "shop", "weaver", "装饰方块类 64个/小时 (彩色地毯/羊毛)"),
                new BlueprintSummary("norman_glassblower", "诺曼琉璃工坊", "norman", "YELLOW_STAINED_GLASS", 17, 9, 13, 5, 2, -1, "shop", "glassblower", "装饰方块类 64个/小时 (彩绘玻璃/玻璃)"),
                new BlueprintSummary("japanese_small_house", "和风雅居小屋", "japanese", "CHERRY_DOOR", 17, 8, 21, 1, 0, -1, "residential", "", ""),
                new BlueprintSummary("japanese_medium_house", "和风中庭宅邸", "japanese", "BAMBOO_DOOR", 22, 12, 21, 1, 0, -1, "residential", "", ""),
                new BlueprintSummary("japanese_large_house", "和风大名府邸", "japanese", "SOUL_LANTERN", 24, 12, 30, 1, 0, -1, "residential", "", ""),
                new BlueprintSummary("byzantine_house", "拜占庭拱廊民宅", "byzantines", "TERRACOTTA", 18, 9, 13, 1, 2, -1, "residential", "", ""),
                new BlueprintSummary("byzantine_villa", "拜占庭城邦别墅", "byzantines", "QUARTZ_PILLAR", 18, 15, 32, 1, 2, -2, "residential", "", ""),
                new BlueprintSummary("mayan_small_house", "玛雅丛林小屋", "mayan", "JUNGLE_DOOR", 8, 7, 10, 1, 2, -1, "residential", "", ""),
                new BlueprintSummary("mayan_large_house", "玛雅贵族大宅", "mayan", "CHISELED_STONE_BRICKS", 18, 15, 18, 1, 1, -1, "residential", "", ""),
                new BlueprintSummary("indian_small_house", "拉杰普特庭院小屋", "indian", "SANDSTONE", 8, 7, 11, 1, 2, -1, "residential", "", ""),
                new BlueprintSummary("indian_estate", "拉杰普特王公府邸", "indian", "SMOOTH_RED_SANDSTONE", 24, 16, 23, 1, 1, -1, "residential", "", ""),
                new BlueprintSummary("inuit_large_house", "因纽特极地大木屋", "inuit", "SPRUCE_DOOR", 16, 6, 11, 1, 2, -1, "residential", "", ""),
                new BlueprintSummary("seljuk_medium_house", "塞尔柱穹顶大宅", "seljuk", "CYAN_GLAZED_TERRACOTTA", 14, 10, 14, 1, 2, -1, "residential", "", ""),
                new BlueprintSummary("geminicat_warehouse", "猫猫共享大仓库", "geminicat", "CHEST", 11, 7, 9, 3, 0, -1, "storage", "", "")
        );
    }

    private static final class WandGuiHolder implements InventoryHolder {
        @Override
        public Inventory getInventory() {
            return null;
        }
    }

    private record PreviewState(String blueprintId, String upgradeRegionId, String demolishRegionId, Location anchor, String lookDir, String doorFacing, long timestampMs, UUID previewId, BukkitRunnable task, List<BlockDisplay> holograms) {
    }

    private record HologramBlockSpec(int dx, int dy, int dz, String state) {
    }

    private record BlueprintSummary(
            String id,
            String name,
            String culture,
            String icon,
            int width,
            int height,
            int depth,
            int levelsCount,
            int orientation,
            int groundLevel,
            String category,
            String shop,
            String shopSummary
    ) {
    }

    private record ShopBuildingRecord(
            String id,
            String blueprintId,
            String name,
            String world,
            int minX,
            int minY,
            int minZ,
            int maxX,
            int maxY,
            int maxZ,
            long lastRestockAtMs
    ) {
    }

    private record ProtectedRegion(
            String id,
            String name,
            String world,
            int minX,
            int minY,
            int minZ,
            int maxX,
            int maxY,
            int maxZ,
            int buffer,
            String createdAt
    ) {
        String blueprintId() {
            if (id == null) {
                return "";
            }
            int at = id.indexOf('@');
            return at > 0 ? id.substring(0, at) : id;
        }

        boolean containsStrict(Block b) {
            if (b == null || b.getWorld() == null) {
                return false;
            }
            if (!world.equalsIgnoreCase(b.getWorld().getName())) {
                return false;
            }
            int x = b.getX();
            int y = b.getY();
            int z = b.getZ();
            return x >= minX && x <= maxX
                    && z >= minZ && z <= maxZ
                    && y >= minY && y <= maxY;
        }

        boolean containsWithBuffer(Block b) {
            if (b == null || b.getWorld() == null) {
                return false;
            }
            if (!world.equalsIgnoreCase(b.getWorld().getName())) {
                return false;
            }
            int x = b.getX();
            int y = b.getY();
            int z = b.getZ();
            int buf = Math.max(0, buffer);
            return x >= minX - buf && x <= maxX + buf
                    && z >= minZ - buf && z <= maxZ + buf
                    && y >= minY - 4 && y <= maxY + buf;
        }
    }

    boolean isGeminiCatBotEntity(Entity entity) {
        return isGeminiCatBot(entity);
    }

    private boolean isGeminiCatBot(Entity entity) {
        if (!(entity instanceof Player player)) {
            return false;
        }
        String target = botUsername;
        return target != null && !target.isBlank() && player.getName().equalsIgnoreCase(target);
    }

    private boolean isLocalPrivateServerOrLoopback(Player player) {
        if (player == null) {
            return false;
        }
        if (isGeminiCatBot(player)) {
            return true;
        }
        if (player.getAddress() != null && player.getAddress().getAddress() != null
                && player.getAddress().getAddress().isLoopbackAddress()) {
            return true;
        }
        String serverIp = Bukkit.getIp();
        if (serverIp != null) {
            String trimmed = serverIp.trim();
            if ("127.0.0.1".equals(trimmed)
                    || "localhost".equalsIgnoreCase(trimmed)
                    || "::1".equals(trimmed)) {
                return true;
            }
        }
        return false;
    }

    private void defuseCreeper(Creeper creeper) {
        try {
            if (creeper.isIgnited()) {
                creeper.setIgnited(false);
            }
            if (creeper.getFuseTicks() > 0) {
                creeper.setFuseTicks(0);
            }
        } catch (Exception ignored) {
        }
    }

    private Player findOnlineBotPlayer() {
        String target = botUsername;
        if (target == null || target.isBlank()) {
            return null;
        }
        Player exact = Bukkit.getPlayerExact(target);
        if (exact != null) {
            return exact;
        }
        for (Player p : Bukkit.getOnlinePlayers()) {
            if (p.getName().equalsIgnoreCase(target)) {
                return p;
            }
        }
        return null;
    }

    private void syncBotSleepingIgnored() {
        // EssentialsX 会为本地 auto-OP 人类玩家自动开启 sleepingIgnored=true，
        // 导致玩家清醒时只要 Bot 躺床就触发 "Sleeping through this night" 广播与跳夜闪烁。
        // 统一将所有在线非 Bot 人类玩家的 sleepingIgnored 保持为 false。
        for (Player p : Bukkit.getOnlinePlayers()) {
            if (!isGeminiCatBot(p) && p.isSleepingIgnored()) {
                p.setSleepingIgnored(false);
            }
        }
        Player botPlayer = findOnlineBotPlayer();
        if (botPlayer == null || !botPlayer.isOnline()) {
            return;
        }
        World w = botPlayer.getWorld();
        boolean anyHumanOnline = w.getPlayers().stream()
                .anyMatch(p -> p.isOnline() && !isGeminiCatBot(p));
        if (botPlayer.isSleepingIgnored() != anyHumanOnline) {
            botPlayer.setSleepingIgnored(anyHumanOnline);
        }
    }

    /** 方案 B：周期检测 GeminiCat 周围 10 格内苦力怕，清除仇恨、重置引信并利用原生 Pathfinder 驱离 */
    private void tickCreeperRepel() {
        if (++sleepSyncTickCounter >= 5) {
            sleepSyncTickCounter = 0;
            syncBotSleepingIgnored();
        }
        Player botPlayer = findOnlineBotPlayer();
        if (botPlayer == null || !botPlayer.isOnline() || botPlayer.isDead()) {
            return;
        }
        if (hideBotArmor && ++armorHideTickCounter >= 10) {
            armorHideTickCounter = 0;
            syncBotHiddenArmor(botPlayer, false);
        }
        Location botLoc = botPlayer.getLocation();
        double maxDistSq = CREEPER_REPEL_RADIUS * CREEPER_REPEL_RADIUS;
        boolean repathThisTick = (++creeperPathTickCounter % 3 == 0);

        for (Entity nearby : botPlayer.getNearbyEntities(CREEPER_REPEL_RADIUS, 6.0, CREEPER_REPEL_RADIUS)) {
            if (!(nearby instanceof Creeper creeper) || !creeper.isValid() || creeper.isDead()) {
                continue;
            }
            Location cLoc = creeper.getLocation();
            double distSq = cLoc.distanceSquared(botLoc);
            if (distSq > maxDistSq) {
                continue;
            }

            if (creeper.getTarget() != null && (isGeminiCatBot(creeper.getTarget()) || distSq <= 64.0)) {
                creeper.setTarget(null);
            }
            defuseCreeper(creeper);

            Vector away = cLoc.toVector().subtract(botLoc.toVector()).setY(0);
            if (away.lengthSquared() < 0.01) {
                away = new Vector(1.0, 0.0, 0.0);
            }
            away.normalize();

            if (repathThisTick || !creeper.getPathfinder().hasPath()) {
                Location fleeTarget = cLoc.clone().add(away.clone().multiply(8.0));
                World world = fleeTarget.getWorld();
                if (world != null && world.isChunkLoaded(fleeTarget.getBlockX() >> 4, fleeTarget.getBlockZ() >> 4)) {
                    for (int stepUp = 0; stepUp < 2; stepUp++) {
                        if (!world.getBlockAt(fleeTarget).getType().isSolid()) {
                            break;
                        }
                        fleeTarget.add(0, 1, 0);
                    }
                }
                creeper.getPathfinder().moveTo(fleeTarget, CREEPER_FLEE_SPEED);
            }

            if (distSq <= 36.0 && creeper.isOnGround()) {
                Vector currentVel = creeper.getVelocity();
                double inwardDot = currentVel.getX() * away.getX() + currentVel.getZ() * away.getZ();
                if (inwardDot < 0.12) {
                    creeper.setVelocity(new Vector(away.getX() * 0.26, currentVel.getY(), away.getZ() * 0.26));
                }
            }
        }
    }

    private boolean isBlockProtectedFromExplosion(Block block) {
        if (block == null || block.getWorld() == null) {
            return false;
        }
        int spawnRad = spawnProtectionRadius;
        if (spawnRad > 0 && block.getWorld().getEnvironment() == World.Environment.NORMAL) {
            Location spawn = block.getWorld().getSpawnLocation();
            long dx = (long) block.getX() - spawn.getBlockX();
            long dz = (long) block.getZ() - spawn.getBlockZ();
            if (dx * dx + dz * dz <= (long) spawnRad * spawnRad) {
                return true;
            }
        }
        for (ProtectedRegion region : protectedRegions.values()) {
            if (region.containsWithBuffer(block)) {
                return true;
            }
        }
        return false;
    }

    private static boolean hasNonNull(JsonObject obj, String key) {
        return obj != null && obj.has(key) && !obj.get(key).isJsonNull();
    }

    boolean intersectsAnyProtectedRegion(
            String worldName,
            int minX,
            int minY,
            int minZ,
            int maxX,
            int maxY,
            int maxZ
    ) {
        if (worldName == null || worldName.isBlank()) {
            return false;
        }
        for (ProtectedRegion region : protectedRegions.values()) {
            if (!worldName.equalsIgnoreCase(region.world())) {
                continue;
            }
            int buf = Math.max(0, region.buffer());
            if (maxX >= region.minX() - buf && minX <= region.maxX() + buf
                    && maxY >= region.minY() - buf && minY <= region.maxY() + buf
                    && maxZ >= region.minZ() - buf && minZ <= region.maxZ() + buf) {
                return true;
            }
        }
        return false;
    }

    void writeJsonFileAtomically(File targetFile, String jsonContent, String label, boolean forceSync) {
        if (targetFile == null || jsonContent == null) {
            return;
        }
        Runnable ioTask = () -> {
            synchronized (fileIoLock) {
                try {
                    File parent = targetFile.getParentFile();
                    if (parent != null && !parent.exists()) {
                        parent.mkdirs();
                    }
                    Path targetPath = targetFile.toPath();
                    Path tmpPath = targetPath.resolveSibling(targetFile.getName() + ".tmp");
                    Files.writeString(tmpPath, jsonContent, StandardCharsets.UTF_8);
                    try {
                        Files.move(tmpPath, targetPath, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
                    } catch (AtomicMoveNotSupportedException ignored) {
                        Files.move(tmpPath, targetPath, StandardCopyOption.REPLACE_EXISTING);
                    }
                } catch (Exception ex) {
                    getLogger().warning("Failed to save " + label + ": " + ex.getMessage());
                }
            }
        };
        if (!forceSync && isEnabled()) {
            Bukkit.getScheduler().runTaskAsynchronously(this, ioTask);
        } else {
            ioTask.run();
        }
    }

    private void loadProtectedRegions() {
        protectedRegions.clear();
        if (protectedRegionsFile == null || !protectedRegionsFile.exists()) {
            saveProtectedRegions();
            return;
        }
        try {
            String raw = Files.readString(protectedRegionsFile.toPath(), StandardCharsets.UTF_8);
            JsonElement rootEl = JsonParser.parseString(raw);
            if (!rootEl.isJsonObject()) {
                return;
            }
            JsonObject root = rootEl.getAsJsonObject();
            if (hasNonNull(root, "spawnProtectionRadius")) {
                spawnProtectionRadius = Math.max(0, root.get("spawnProtectionRadius").getAsInt());
            }
            if (hasNonNull(root, "botUsername") && !root.get("botUsername").getAsString().isBlank()) {
                botUsername = root.get("botUsername").getAsString().trim();
            }
            // 默认强制隐藏猫猫全部护甲外观（保留真实防御与鞘翅可见），避免历史持久化误关遮挡 3D 皮肤
            hideBotArmor = true;
            if (hasNonNull(root, "autoOpLocalPlayers")) {
                autoOpLocalPlayers = root.get("autoOpLocalPlayers").getAsBoolean();
            } else {
                autoOpLocalPlayers = true;
            }
            if (hasNonNull(root, "regions") && root.get("regions").isJsonArray()) {
                for (JsonElement el : root.getAsJsonArray("regions")) {
                    if (!el.isJsonObject()) {
                        continue;
                    }
                    try {
                        JsonObject o = el.getAsJsonObject();
                        String id = hasNonNull(o, "id") ? o.get("id").getAsString() : "";
                        if (id.isBlank()
                                || !hasNonNull(o, "minX") || !hasNonNull(o, "minY") || !hasNonNull(o, "minZ")
                                || !hasNonNull(o, "maxX") || !hasNonNull(o, "maxY") || !hasNonNull(o, "maxZ")) {
                            continue;
                        }
                        String name = hasNonNull(o, "name") ? o.get("name").getAsString() : id;
                        String world = hasNonNull(o, "world") ? o.get("world").getAsString() : "world";
                        int minX = o.get("minX").getAsInt();
                        int minY = o.get("minY").getAsInt();
                        int minZ = o.get("minZ").getAsInt();
                        int maxX = o.get("maxX").getAsInt();
                        int maxY = o.get("maxY").getAsInt();
                        int maxZ = o.get("maxZ").getAsInt();
                        int buffer = hasNonNull(o, "buffer") ? o.get("buffer").getAsInt() : DEFAULT_BUILDING_BUFFER;
                        String createdAt = hasNonNull(o, "createdAt") ? o.get("createdAt").getAsString() : Instant.now().toString();
                        if (hasNonNull(o, "completedOperation")) {
                            completedDemolitions.put(id, o.get("completedOperation").getAsString());
                        }
                        protectedRegions.put(id, new ProtectedRegion(id, name, world, minX, minY, minZ, maxX, maxY, maxZ, buffer, createdAt));
                    } catch (Exception entryEx) {
                        getLogger().warning("Skipping malformed protected region entry: " + entryEx.getMessage());
                    }
                }
            }
        } catch (Exception ex) {
            getLogger().warning("Failed to load protected_regions.json: " + ex.getMessage());
        }
    }

    private void saveProtectedRegions() {
        saveProtectedRegions(true);
    }

    private void saveProtectedRegions(boolean forceSync) {
        if (protectedRegionsFile == null) {
            return;
        }
        JsonObject root = new JsonObject();
        root.addProperty("spawnProtectionRadius", spawnProtectionRadius);
        root.addProperty("botUsername", botUsername);
        root.addProperty("hideBotArmor", hideBotArmor);
        root.addProperty("autoOpLocalPlayers", autoOpLocalPlayers);
        JsonArray arr = new JsonArray();
        for (ProtectedRegion r : protectedRegions.values()) {
            JsonObject o = new JsonObject();
            o.addProperty("id", r.id());
            if (completedDemolitions.containsKey(r.id())) o.addProperty("completedOperation", completedDemolitions.get(r.id()));
            o.addProperty("name", r.name());
            o.addProperty("world", r.world());
            o.addProperty("minX", r.minX());
            o.addProperty("minY", r.minY());
            o.addProperty("minZ", r.minZ());
            o.addProperty("maxX", r.maxX());
            o.addProperty("maxY", r.maxY());
            o.addProperty("maxZ", r.maxZ());
            o.addProperty("buffer", r.buffer());
            o.addProperty("createdAt", r.createdAt());
            arr.add(o);
        }
        root.add("regions", arr);
        writeJsonFileAtomically(protectedRegionsFile, gson.toJson(root), "protected_regions.json", forceSync);
    }

    private void handleConstructionCrate(Player bot, String[] args) {
        if (args.length != 7 || !bot.getWorld().getName().equals(args[3])) return;
        String job = UUID.fromString(args[2]).toString();
        World world = bot.getWorld();
        int x = Integer.parseInt(args[4]), y = Integer.parseInt(args[5]), z = Integer.parseInt(args[6]);
        if (!world.isChunkLoaded(x >> 4, z >> 4)) return;
        Block block = world.getBlockAt(x,y,z);
        NamespacedKey key = new NamespacedKey(this, "geminicat_build");
        String owner = world.getUID() + "/" + bot.getUniqueId() + "/" + job;
        if ("create".equals(args[1])) {
            if (!block.getType().isAir() && !block.isReplaceable()) return;
            block.setType(Material.BARREL, false);
            if (block.getState() instanceof Container crate) {
                crate.getPersistentDataContainer().set(key, PersistentDataType.STRING, owner);
                crate.update(false, false);
            }
            return;
        }
        String result = "replaced";
        if (block.getType() == Material.BARREL && block.getState() instanceof Container crate
                && owner.equals(crate.getPersistentDataContainer().get(key, PersistentDataType.STRING))) {
            Inventory inv = crate.getInventory();
            if ("stash".equals(args[1])) {
                for (int slot = 0; slot < 36 && inv.firstEmpty() >= 0; slot++) {
                    ItemStack stack = bot.getInventory().getItem(slot);
                    if (stack == null || !job.equals(stack.getPersistentDataContainer().get(key, PersistentDataType.STRING))) continue;
                    inv.setItem(inv.firstEmpty(), stack);
                    bot.getInventory().setItem(slot, null);
                }
                return;
            }
            if (!"cleanup".equals(args[1])) return;
            for (int slot = 0; slot < inv.getSize(); slot++) {
                ItemStack stack = inv.getItem(slot);
                if (stack != null && job.equals(stack.getPersistentDataContainer().get(key, PersistentDataType.STRING))) {
                    inv.setItem(slot, null);
                }
            }
            if (inv.isEmpty()) {
                block.setType(Material.AIR, false);
                result = "removed";
            } else {
                // Refresh the snapshot after the live inventory edits before updating tile data.
                if (block.getState() instanceof Container retained) {
                    retained.getPersistentDataContainer().remove(key);
                    retained.update(false, false);
                }
                result = "private";
            }
        }
        if (!"cleanup".equals(args[1])) return;
        JsonObject receipt = new JsonObject();
        receipt.addProperty("action", "crate_receipt");
        receipt.addProperty("world", world.getName());
        receipt.addProperty("jobId", job);
        receipt.addProperty("result", result);
        requestWand(receipt, (response, error) -> {
            if (error != null) getLogger().warning("施工箱清理回执未确认 " + job);
        });
    }

    private boolean handleMillProtectCommand(CommandSender sender, String[] args) {
        if (!hasPrivilegedSenderAccess(sender, "geminicat.millprotect.use")) {
            sender.sendMessage("§c你没有权限使用 /millprotect。");
            return true;
        }
        if (args.length == 0 || "status".equalsIgnoreCase(args[0]) || "list".equalsIgnoreCase(args[0])) {
            sender.sendMessage("§6[村庄防爆保护] §f出生点保护半径: §e" + spawnProtectionRadius + " 格 §7| §f防苦力怕 Bot: §b" + botUsername + " §7| §f已登记建筑区: §a" + protectedRegions.size() + " §7| §fautoOpLocal=§e" + autoOpLocalPlayers);
            for (ProtectedRegion r : protectedRegions.values()) {
                sender.sendMessage("§7 - §e" + r.id() + " §f(" + r.name() + ") [" + r.world() + ": "
                        + r.minX() + "," + r.minY() + "," + r.minZ() + " ~ " + r.maxX() + "," + r.maxY() + "," + r.maxZ()
                        + ", 缓冲 +" + r.buffer() + "]");
            }
            return true;
        }

        String sub = args[0].toLowerCase(Locale.ROOT);
        if ("refund".equals(sub) && args.length == 2 && sender instanceof Player bot && isGeminiCatBot(bot)) {
            cancelledMarvelId = args[1];
            if (notreDameWandConsumed && cancelledMarvelId.equals(notreDameJobId)) {
                notreDameJobId = "";
                notreDameWandConsumed = false;
                notreDameBuiltAt = "";
                notreDameAnchor = "";
                notreDameWandToken = UUID.randomUUID().toString();
                refundPending = true;
                saveMilestones(true);
                deliverMarvelRefund(Bukkit.getPlayerExact(notreDameWandGrantedTo));
            }
            return true;
        }
        if ("crate".equals(sub)) {
            if (sender instanceof Player bot && isGeminiCatBot(bot)) handleConstructionCrate(bot, args);
            return true;
        }
        if ("add".equals(sub)) {
            if (args.length < 9) {
                sender.sendMessage("§e用法: /millprotect add <id> <world> <minX> <minY> <minZ> <maxX> <maxY> <maxZ> [buffer] [name...]");
                return true;
            }
            try {
                String id = args[1].trim();
                String world = args[2].trim();
                int x1 = Integer.parseInt(args[3]);
                int y1 = Integer.parseInt(args[4]);
                int z1 = Integer.parseInt(args[5]);
                int x2 = Integer.parseInt(args[6]);
                int y2 = Integer.parseInt(args[7]);
                int z2 = Integer.parseInt(args[8]);
                int buffer = args.length >= 10 ? Math.max(0, Integer.parseInt(args[9])) : DEFAULT_BUILDING_BUFFER;
                String name = id;
                if (args.length >= 11) {
                    name = String.join(" ", java.util.Arrays.copyOfRange(args, 10, args.length));
                }
                ProtectedRegion reg = new ProtectedRegion(
                        id, name, world,
                        Math.min(x1, x2), Math.min(y1, y2), Math.min(z1, z2),
                        Math.max(x1, x2), Math.max(y1, y2), Math.max(z1, z2),
                        buffer, Instant.now().toString()
                );
                protectedRegions.put(id, reg);
                saveProtectedRegions();
                sender.sendMessage("§6[村庄防爆保护] §a已登记保护区 §e" + id + " §7(缓冲 +" + buffer + " 格)");
            } catch (NumberFormatException ex) {
                sender.sendMessage("§c坐标/缓冲参数必须是整数。");
            }
            return true;
        }
        if ("remove".equals(sub) && args.length >= 2) {
            String targetId = args[1].trim();
            ProtectedRegion removed = protectedRegions.remove(targetId);
            saveProtectedRegions();
            if (shopBuildings.remove(targetId) != null) {
                saveShopBuildings();
            }
            sender.sendMessage(removed != null
                    ? "§6[村庄防爆保护] §a已移除保护区 " + args[1]
                    : "§6[村庄防爆保护] §c未找到保护区 " + args[1]);
            return true;
        }
        if ("spawnradius".equals(sub) && args.length >= 2) {
            try {
                spawnProtectionRadius = Math.max(0, Integer.parseInt(args[1]));
                saveProtectedRegions();
                sender.sendMessage("§6[村庄防爆保护] §a世界出生点防爆半径已设为 §e" + spawnProtectionRadius + " 格。");
            } catch (NumberFormatException ex) {
                sender.sendMessage("§c半径必须是整数。");
            }
            return true;
        }
        if ("botname".equals(sub) && args.length >= 2) {
            botUsername = args[1].trim();
            saveProtectedRegions();
            sender.sendMessage("§6[村庄防爆保护] §a防苦力怕光环 Bot 已设为 §b" + botUsername);
            return true;
        }
        if ("autoop".equals(sub)) {
            if (args.length < 2) {
                sender.sendMessage("§e用法: /millprotect autoop <on|off>");
                return true;
            }
            String val = args[1].trim().toLowerCase(Locale.ROOT);
            if ("on".equals(val) || "true".equals(val)) {
                autoOpLocalPlayers = true;
            } else if ("off".equals(val) || "false".equals(val)) {
                autoOpLocalPlayers = false;
            } else {
                sender.sendMessage("§c参数必须是 on 或 off。用法: /millprotect autoop <on|off>");
                return true;
            }
            saveProtectedRegions();
            sender.sendMessage("§6[村庄防爆保护] §a本机私服进服自动 OP 与自动传送已设为 §e" + (autoOpLocalPlayers ? "开启 (on)" : "关闭 (off)"));
            return true;
        }
        sender.sendMessage("§e用法: /millprotect <list|status|add|remove|spawnradius|botname|autoop>");
        return true;
    }

    private enum ShopGoodKind {
        MILL_GEAR,
        MILL_FOOD,
        MILL_BLOCK,
        VANILLA,
        NAMED_VANILLA
    }

    private enum ShopRestockMode {
        PICK_EACH_RANDOM,
        SPLIT_ACROSS_ALL,
        PICK_ONE_STACK
    }

    private record ShopGoodSpec(
            ShopGoodKind kind,
            String registryId,
            Material fallbackMaterial,
            String customDisplayName,
            List<String> customLore
    ) {
        static ShopGoodSpec gear(String gearId, Material fallbackMat, String fallbackName, List<String> fallbackLore) {
            return new ShopGoodSpec(ShopGoodKind.MILL_GEAR, gearId, fallbackMat, fallbackName, fallbackLore);
        }

        static ShopGoodSpec food(String foodId, Material fallbackMat) {
            return new ShopGoodSpec(ShopGoodKind.MILL_FOOD, foodId, fallbackMat, "", List.of());
        }

        static ShopGoodSpec block(String blockId, Material fallbackMat) {
            return new ShopGoodSpec(ShopGoodKind.MILL_BLOCK, blockId, fallbackMat, "", List.of());
        }

        static ShopGoodSpec vanilla(Material mat) {
            return new ShopGoodSpec(ShopGoodKind.VANILLA, "", mat, "", List.of());
        }

        static ShopGoodSpec namedVanilla(Material mat, String displayName, List<String> lore) {
            return new ShopGoodSpec(ShopGoodKind.NAMED_VANILLA, "", mat, displayName, lore);
        }
    }

    private record ShopProfile(
            String blueprintId,
            String culture,
            String buildingType,
            String rateDescription,
            long restockIntervalMs,
            int minItems,
            int maxItems,
            int maxStackPerSlot,
            ShopRestockMode mode,
            List<ShopGoodSpec> goods
    ) {
    }

    private static final Map<String, ShopProfile> SHOP_PROFILES = buildShopProfiles();

    private static void registerProfile(Map<String, ShopProfile> map, ShopProfile profile) {
        map.put(profile.blueprintId().toLowerCase(Locale.ROOT), profile);
    }

    private static Map<String, ShopProfile> buildShopProfiles() {
        Map<String, ShopProfile> map = new LinkedHashMap<>();
        long hourly = SHOP_RESTOCK_INTERVAL_MS;

        // ==================== 诺曼 (Norman) - 完整保留既有 16 座商铺行为 ====================
        registerProfile(map, new ShopProfile(
                "norman_forge", "norman", "forge",
                "工具类 1-2个/小时 (千年村庄诺曼精锻斧/镐/铲/锄)",
                hourly, 1, 2, 1, ShopRestockMode.PICK_EACH_RANDOM,
                List.of(
                        ShopGoodSpec.gear("norman_axe", Material.IRON_AXE, "§b⚒ 诺曼精锻战斧", List.of("§7诺曼铁匠工坊出品")),
                        ShopGoodSpec.gear("norman_pickaxe", Material.IRON_PICKAXE, "§b⚒ 诺曼精锻矿镐", List.of("§7诺曼铁匠工坊出品")),
                        ShopGoodSpec.gear("norman_shovel", Material.IRON_SHOVEL, "§b⚒ 诺曼工兵铁铲", List.of("§7诺曼铁匠工坊出品")),
                        ShopGoodSpec.gear("norman_hoe", Material.IRON_HOE, "§b⚒ 诺曼精锻农锄", List.of("§7诺曼铁匠工坊出品"))
                )
        ));
        registerProfile(map, new ShopProfile(
                "norman_armoury", "norman", "armoury",
                "装备类 1-2个/小时 (千年村庄诺曼骑士阔剑/3D锁甲套装)",
                hourly, 1, 2, 1, ShopRestockMode.PICK_EACH_RANDOM,
                List.of(
                        ShopGoodSpec.gear("norman_sword", Material.IRON_SWORD, "§b⚔ 诺曼骑士阔剑", List.of("§7诺曼军械盔甲铺锻造")),
                        ShopGoodSpec.gear("norman_helmet", Material.IRON_HELMET, "§b🛡 诺曼骑士头盔", List.of("§7诺曼军械盔甲铺锻造")),
                        ShopGoodSpec.gear("norman_chestplate", Material.IRON_CHESTPLATE, "§b🛡 诺曼锁子胸甲", List.of("§7诺曼军械盔甲铺锻造")),
                        ShopGoodSpec.gear("norman_leggings", Material.IRON_LEGGINGS, "§b🛡 诺曼骑士护腿", List.of("§7诺曼军械盔甲铺锻造")),
                        ShopGoodSpec.gear("norman_boots", Material.IRON_BOOTS, "§b🛡 诺曼骑士战靴", List.of("§7诺曼军械盔甲铺锻造"))
                )
        ));
        registerProfile(map, new ShopProfile(
                "norman_bakery", "norman", "bakery",
                "食物类 6-10个/小时 (诺曼烘烤面包)",
                hourly, 6, 10, 64, ShopRestockMode.PICK_ONE_STACK,
                List.of(ShopGoodSpec.namedVanilla(
                        Material.BREAD, "§6🥖 诺曼石炉烘烤面包", List.of("§7诺曼面包房石炉现烤香麦面包", "§8每小时商铺补货产出")
                ))
        ));
        registerProfile(map, new ShopProfile(
                "norman_tavern", "norman", "tavern",
                "食物类 6-10个/小时 (鲜酿苹果酒/卡尔瓦多斯)",
                hourly, 6, 10, 16, ShopRestockMode.SPLIT_ACROSS_ALL,
                List.of(
                        ShopGoodSpec.food("cider", Material.APPLE),
                        ShopGoodSpec.food("calva", Material.HONEY_BOTTLE)
                )
        ));
        registerProfile(map, new ShopProfile(
                "norman_cattlefarm", "norman", "cattlefarm",
                "食物类 6-10个/小时 (诺曼慢炖牛肚/牛排)",
                hourly, 6, 10, 32, ShopRestockMode.SPLIT_ACROSS_ALL,
                List.of(
                        ShopGoodSpec.food("tripes", Material.COOKED_BEEF),
                        ShopGoodSpec.vanilla(Material.COOKED_BEEF)
                )
        ));
        registerProfile(map, new ShopProfile(
                "norman_pigfarm", "norman", "pigfarm",
                "食物类 6-10个/小时 (诺曼传统煎血肠/猪排)",
                hourly, 6, 10, 32, ShopRestockMode.SPLIT_ACROSS_ALL,
                List.of(
                        ShopGoodSpec.food("boudin", Material.COOKED_PORKCHOP),
                        ShopGoodSpec.vanilla(Material.COOKED_PORKCHOP)
                )
        ));
        registerProfile(map, new ShopProfile(
                "norman_orchard", "norman", "orchard",
                "食物类 6-10个/小时 (鲜酿苹果酒/苹果)",
                hourly, 6, 10, 32, ShopRestockMode.SPLIT_ACROSS_ALL,
                List.of(
                        ShopGoodSpec.food("cider", Material.APPLE),
                        ShopGoodSpec.vanilla(Material.APPLE)
                )
        ));
        registerProfile(map, new ShopProfile(
                "norman_farm", "norman", "farm",
                "食物类 6-10个/小时 (面包/烤马铃薯/胡萝卜)",
                hourly, 6, 10, 32, ShopRestockMode.SPLIT_ACROSS_ALL,
                List.of(
                        ShopGoodSpec.vanilla(Material.BREAD),
                        ShopGoodSpec.vanilla(Material.BAKED_POTATO),
                        ShopGoodSpec.vanilla(Material.CARROT)
                )
        ));
        List<ShopGoodSpec> normanInnGoods = List.of(
                ShopGoodSpec.food("tripes", Material.COOKED_BEEF),
                ShopGoodSpec.food("boudin", Material.COOKED_PORKCHOP),
                ShopGoodSpec.food("cider", Material.APPLE),
                ShopGoodSpec.vanilla(Material.BREAD)
        );
        registerProfile(map, new ShopProfile(
                "norman_inn", "norman", "inn",
                "食物类 6-10个/小时 (慢炖牛肚/煎血肠/苹果酒)",
                hourly, 6, 10, 32, ShopRestockMode.SPLIT_ACROSS_ALL, normanInnGoods
        ));
        registerProfile(map, new ShopProfile(
                "norman_guesthouse", "norman", "guesthouse",
                "食物类 6-10个/小时 (慢炖牛肚/煎血肠/苹果酒)",
                hourly, 6, 10, 32, ShopRestockMode.SPLIT_ACROSS_ALL, normanInnGoods
        ));
        registerProfile(map, new ShopProfile(
                "norman_manor", "norman", "manor",
                "装饰方块类 64个/小时 (木筋墙/茅草/夯土墙)",
                hourly, 64, 64, 64, ShopRestockMode.PICK_ONE_STACK,
                List.of(
                        ShopGoodSpec.block("timber_frame_plain", Material.OAK_PLANKS),
                        ShopGoodSpec.block("timber_frame_cross", Material.OAK_PLANKS),
                        ShopGoodSpec.block("thatch", Material.HAY_BLOCK),
                        ShopGoodSpec.block("dirt_wall", Material.DIRT)
                )
        ));
        registerProfile(map, new ShopProfile(
                "norman_carpenter", "norman", "carpenter",
                "装饰方块类 64个/小时 (诺曼木筋墙/橡木板)",
                hourly, 64, 64, 64, ShopRestockMode.PICK_ONE_STACK,
                List.of(
                        ShopGoodSpec.block("timber_frame_cross", Material.STRIPPED_OAK_WOOD),
                        ShopGoodSpec.block("timber_frame_plain", Material.WHITE_TERRACOTTA),
                        ShopGoodSpec.vanilla(Material.OAK_PLANKS)
                )
        ));
        registerProfile(map, new ShopProfile(
                "norman_lumberman", "norman", "lumberman",
                "装饰方块类 64个/小时 (橡木/白桦/云杉原木)",
                hourly, 64, 64, 64, ShopRestockMode.PICK_ONE_STACK,
                List.of(
                        ShopGoodSpec.vanilla(Material.OAK_LOG),
                        ShopGoodSpec.vanilla(Material.BIRCH_LOG),
                        ShopGoodSpec.vanilla(Material.SPRUCE_LOG)
                )
        ));
        registerProfile(map, new ShopProfile(
                "norman_glassblower", "norman", "glassblower",
                "装饰方块类 64个/小时 (彩绘玻璃/玻璃)",
                hourly, 64, 64, 64, ShopRestockMode.PICK_ONE_STACK,
                List.of(
                        ShopGoodSpec.vanilla(Material.WHITE_STAINED_GLASS),
                        ShopGoodSpec.vanilla(Material.YELLOW_STAINED_GLASS),
                        ShopGoodSpec.vanilla(Material.RED_STAINED_GLASS),
                        ShopGoodSpec.vanilla(Material.BLUE_STAINED_GLASS),
                        ShopGoodSpec.vanilla(Material.GLASS)
                )
        ));
        registerProfile(map, new ShopProfile(
                "norman_weaver", "norman", "weaver",
                "装饰方块类 64个/小时 (彩色地毯/羊毛)",
                hourly, 64, 64, 64, ShopRestockMode.PICK_ONE_STACK,
                List.of(
                        ShopGoodSpec.vanilla(Material.RED_CARPET),
                        ShopGoodSpec.vanilla(Material.WHITE_CARPET),
                        ShopGoodSpec.vanilla(Material.YELLOW_CARPET),
                        ShopGoodSpec.vanilla(Material.WHITE_WOOL)
                )
        ));
        registerProfile(map, new ShopProfile(
                "norman_guardhouse", "norman", "guardhouse",
                "装饰方块类 64个/小时 (石砖/圆石)",
                hourly, 64, 64, 64, ShopRestockMode.PICK_ONE_STACK,
                List.of(
                        ShopGoodSpec.vanilla(Material.STONE_BRICKS),
                        ShopGoodSpec.vanilla(Material.COBBLESTONE)
                )
        ));

        // ==================== 拜占庭 (Byzantines) ====================
        registerProfile(map, new ShopProfile(
                "byzantine_taverna", "byzantines", "taverna",
                "食物类 6-10个/小时 (拜占庭烤肉/菲达奶酪/皇室葡萄酒)",
                hourly, 6, 10, 32, ShopRestockMode.SPLIT_ACROSS_ALL,
                List.of(
                        ShopGoodSpec.food("souvlaki", Material.COOKED_BEEF),
                        ShopGoodSpec.food("feta", Material.BREAD),
                        ShopGoodSpec.food("winefancy", Material.HONEY_BOTTLE)
                )
        ));
        registerProfile(map, new ShopProfile(
                "byzantine_architect", "byzantines", "architect",
                "装饰方块类 64个/小时 (拜占庭陶瓦/红金马赛克/彩绘壁画)",
                hourly, 64, 64, 64, ShopRestockMode.PICK_ONE_STACK,
                List.of(
                        ShopGoodSpec.block("byzantine_tiles", Material.BRICKS),
                        ShopGoodSpec.block("byzantine_stone_tiles", Material.STONE_BRICKS),
                        ShopGoodSpec.block("byzantine_sandstone_tiles", Material.SMOOTH_SANDSTONE),
                        ShopGoodSpec.block("byzantine_mosaic_red", Material.RED_GLAZED_TERRACOTTA),
                        ShopGoodSpec.block("byzantine_fresco", Material.YELLOW_TERRACOTTA)
                )
        ));
        List<ShopGoodSpec> byzantineTools = List.of(
                ShopGoodSpec.gear("byzantine_axe", Material.IRON_AXE, "§b⚒ 拜占庭双刃斧", List.of("§7拜占庭工坊锻造")),
                ShopGoodSpec.gear("byzantine_pickaxe", Material.IRON_PICKAXE, "§b⚒ 拜占庭采石镐", List.of("§7拜占庭工坊锻造")),
                ShopGoodSpec.gear("byzantine_shovel", Material.IRON_SHOVEL, "§b⚒ 拜占庭工兵铲", List.of("§7拜占庭工坊锻造")),
                ShopGoodSpec.gear("byzantine_hoe", Material.IRON_HOE, "§b⚒ 拜占庭橄榄农锄", List.of("§7拜占庭工坊锻造"))
        );
        registerProfile(map, new ShopProfile(
                "byzantine_forge", "byzantines", "forge",
                "工具类 1-2个/小时 (拜占庭双刃斧/采石镐/工兵铲/农锄)",
                hourly, 1, 2, 1, ShopRestockMode.PICK_EACH_RANDOM, byzantineTools
        ));
        registerProfile(map, new ShopProfile(
                "byzantine_armoury", "byzantines", "armoury",
                "装备类 1-2个/小时 (拜占庭钉头战锤/重骑鳞甲套装)",
                hourly, 1, 2, 1, ShopRestockMode.PICK_EACH_RANDOM,
                List.of(
                        ShopGoodSpec.gear("byzantine_mace", Material.IRON_SWORD, "§b⚔ 拜占庭钉头战锤", List.of("§7拜占庭军械库锻造")),
                        ShopGoodSpec.gear("byzantine_helmet", Material.IRON_HELMET, "§b🛡 拜占庭鳞甲头盔", List.of("§7拜占庭军械库锻造")),
                        ShopGoodSpec.gear("byzantine_chestplate", Material.IRON_CHESTPLATE, "§b🛡 拜占庭鳞甲胸甲", List.of("§7拜占庭军械库锻造")),
                        ShopGoodSpec.gear("byzantine_leggings", Material.IRON_LEGGINGS, "§b🛡 拜占庭鳞甲护腿", List.of("§7拜占庭军械库锻造")),
                        ShopGoodSpec.gear("byzantine_boots", Material.IRON_BOOTS, "§b🛡 拜占庭鳞甲战靴", List.of("§7拜占庭军械库锻造"))
                )
        ));

        // ==================== 和风 (Japanese) ====================
        List<ShopGoodSpec> japaneseFoods = List.of(
                ShopGoodSpec.food("udon", Material.COOKED_BEEF),
                ShopGoodSpec.food("ikayaki", Material.COOKED_COD),
                ShopGoodSpec.food("sake", Material.HONEY_BOTTLE)
        );
        registerProfile(map, new ShopProfile(
                "japanese_peasant", "japanese", "peasant",
                "食物类 6-10个/小时 (和风乌冬面/烤鱿鱼/清酒)",
                hourly, 6, 10, 32, ShopRestockMode.SPLIT_ACROSS_ALL, japaneseFoods
        ));
        registerProfile(map, new ShopProfile(
                "japanese_inn", "japanese", "inn",
                "食物类 6-10个/小时 (和风乌冬面/烤鱿鱼/清酒)",
                hourly, 6, 10, 32, ShopRestockMode.SPLIT_ACROSS_ALL, japaneseFoods
        ));
        registerProfile(map, new ShopProfile(
                "japanese_tavern", "japanese", "tavern",
                "食物类 6-10个/小时 (和风乌冬面/烤鱿鱼/清酒)",
                hourly, 6, 10, 32, ShopRestockMode.SPLIT_ACROSS_ALL, japaneseFoods
        ));
        registerProfile(map, new ShopProfile(
                "japanese_kitchen", "japanese", "kitchen",
                "食物类 6-10个/小时 (和风乌冬面/烤鱿鱼/清酒)",
                hourly, 6, 10, 32, ShopRestockMode.SPLIT_ACROSS_ALL, japaneseFoods
        ));
        registerProfile(map, new ShopProfile(
                "japanese_lookout", "japanese", "lookout",
                "装备类 1-2个/小时 (和风太刀/和风大弓/卫队铠甲)",
                hourly, 1, 2, 1, ShopRestockMode.PICK_EACH_RANDOM,
                List.of(
                        ShopGoodSpec.gear("japanese_tachi", Material.IRON_SWORD, "§b⚔ 和风太刀", List.of("§7和风望楼兵备")),
                        ShopGoodSpec.gear("yumibow", Material.BOW, "§b⚔ 和风大弓", List.of("§7和风望楼兵备")),
                        ShopGoodSpec.gear("japaneseguardhelmet", Material.IRON_HELMET, "§b🛡 和风卫队头盔", List.of("§7和风望楼兵备")),
                        ShopGoodSpec.gear("japaneseguardplate", Material.IRON_CHESTPLATE, "§b🛡 和风卫队胸甲", List.of("§7和风望楼兵备")),
                        ShopGoodSpec.gear("japaneseguardlegs", Material.IRON_LEGGINGS, "§b🛡 和风卫队护腿", List.of("§7和风望楼兵备")),
                        ShopGoodSpec.gear("japaneseguardboots", Material.IRON_BOOTS, "§b🛡 和风卫队战靴", List.of("§7和风望楼兵备"))
                )
        ));
        List<ShopGoodSpec> japaneseArmouryGoods = List.of(
                ShopGoodSpec.gear("japanese_tachi", Material.IRON_SWORD, "§b⚔ 和风太刀", List.of("§7和风锻冶屋出品")),
                ShopGoodSpec.gear("yumibow", Material.BOW, "§b⚔ 和风大弓", List.of("§7和风锻冶屋出品")),
                ShopGoodSpec.gear("japaneseredhelmet", Material.IRON_HELMET, "§b🛡 和风红大铠头盔", List.of("§7和风锻冶屋出品")),
                ShopGoodSpec.gear("japaneseredplate", Material.IRON_CHESTPLATE, "§b🛡 和风红大铠胸甲", List.of("§7和风锻冶屋出品")),
                ShopGoodSpec.gear("japanesebluehelmet", Material.IRON_HELMET, "§b🛡 和风青大铠头盔", List.of("§7和风锻冶屋出品")),
                ShopGoodSpec.gear("japaneseblueplate", Material.IRON_CHESTPLATE, "§b🛡 和风青大铠胸甲", List.of("§7和风锻冶屋出品"))
        );
        registerProfile(map, new ShopProfile(
                "japanese_forge", "japanese", "forge",
                "装备类 1-2个/小时 (和风太刀/和风大弓/武士大铠)",
                hourly, 1, 2, 1, ShopRestockMode.PICK_EACH_RANDOM, japaneseArmouryGoods
        ));
        registerProfile(map, new ShopProfile(
                "japanese_armoury", "japanese", "armoury",
                "装备类 1-2个/小时 (和风太刀/和风大弓/武士大铠)",
                hourly, 1, 2, 1, ShopRestockMode.PICK_EACH_RANDOM, japaneseArmouryGoods
        ));
        registerProfile(map, new ShopProfile(
                "japanese_carpenter", "japanese", "carpenter",
                "装饰方块类 64个/小时 (障子纸墙/和风青灰绿红瓦)",
                hourly, 64, 64, 64, ShopRestockMode.PICK_ONE_STACK,
                List.of(
                        ShopGoodSpec.block("paper_wall", Material.WHITE_WOOL),
                        ShopGoodSpec.block("gray_tiles", Material.STONE_BRICKS),
                        ShopGoodSpec.block("green_tiles", Material.PRISMARINE_BRICKS),
                        ShopGoodSpec.block("red_tiles", Material.BRICKS)
                )
        ));

        // ==================== 印度拉杰普特 (Indian) ====================
        registerProfile(map, new ShopProfile(
                "indian_sculptor", "indian", "sculptor",
                "装饰方块类 64个/小时 (拉杰普特雕花白砖/浅蓝彩砖/红赭砂岩)",
                hourly, 64, 64, 64, ShopRestockMode.PICK_ONE_STACK,
                List.of(
                        ShopGoodSpec.block("mud_brick", Material.MUD_BRICKS),
                        ShopGoodSpec.block("decorated_brick_white", Material.QUARTZ_BRICKS),
                        ShopGoodSpec.block("decorated_brick_light_blue", Material.LIGHT_BLUE_TERRACOTTA),
                        ShopGoodSpec.block("painted_brick_white", Material.WHITE_TERRACOTTA),
                        ShopGoodSpec.block("painted_brick_light_blue", Material.LIGHT_BLUE_CONCRETE),
                        ShopGoodSpec.block("sandstone_carved", Material.CHISELED_SANDSTONE),
                        ShopGoodSpec.block("ochre_sandstone_carved", Material.SMOOTH_SANDSTONE),
                        ShopGoodSpec.block("red_sandstone_carved", Material.CHISELED_RED_SANDSTONE)
                )
        ));
        List<ShopGoodSpec> indianFoods = List.of(
                ShopGoodSpec.food("chickencurry", Material.COOKED_CHICKEN),
                ShopGoodSpec.food("vegcurry", Material.MUSHROOM_STEW),
                ShopGoodSpec.food("rasgulla", Material.COOKIE)
        );
        for (String bType : List.of("kitchen", "tavern", "bakery", "farm")) {
            registerProfile(map, new ShopProfile(
                    "indian_" + bType, "indian", bType,
                    "食物类 6-10个/小时 (印度咖喱鸡/素菜咖喱/甜奶球)",
                    hourly, 6, 10, 32, ShopRestockMode.SPLIT_ACROSS_ALL, indianFoods
            ));
        }

        // ==================== 玛雅 (Mayan) ====================
        List<ShopGoodSpec> mayanBlocks = List.of(
                ShopGoodSpec.block("banco_dry", Material.SANDSTONE),
                ShopGoodSpec.block("banco_painted1", Material.TERRACOTTA),
                ShopGoodSpec.block("banco_painted2", Material.RED_TERRACOTTA),
                ShopGoodSpec.block("banco_gold_pillar", Material.GOLD_BLOCK),
                ShopGoodSpec.block("mayan_gold_block", Material.RAW_GOLD_BLOCK)
        );
        registerProfile(map, new ShopProfile(
                "mayan_artisan", "mayan", "artisan",
                "装饰方块类 64个/小时 (玛雅夯土/彩绘石砖/黄金石柱)",
                hourly, 64, 64, 64, ShopRestockMode.PICK_ONE_STACK, mayanBlocks
        ));
        registerProfile(map, new ShopProfile(
                "mayan_sculptor", "mayan", "sculptor",
                "装饰方块类 64个/小时 (玛雅夯土/彩绘石砖/黄金石柱)",
                hourly, 64, 64, 64, ShopRestockMode.PICK_ONE_STACK, mayanBlocks
        ));
        List<ShopGoodSpec> mayanGear = List.of(
                ShopGoodSpec.gear("mayan_mace", Material.STONE_SWORD, "§b⚔ 玛雅黑曜石战锤", List.of("§7玛雅工坊锻造")),
                ShopGoodSpec.gear("mayan_axe", Material.STONE_AXE, "§b⚒ 玛雅黑曜石斧", List.of("§7玛雅工坊锻造")),
                ShopGoodSpec.gear("mayan_pickaxe", Material.STONE_PICKAXE, "§b⚒ 玛雅黑曜石镐", List.of("§7玛雅工坊锻造")),
                ShopGoodSpec.gear("mayan_shovel", Material.STONE_SHOVEL, "§b⚒ 玛雅黑曜石铲", List.of("§7玛雅工坊锻造")),
                ShopGoodSpec.gear("mayan_hoe", Material.STONE_HOE, "§b⚒ 玛雅黑曜石锄", List.of("§7玛雅工坊锻造"))
        );
        registerProfile(map, new ShopProfile(
                "mayan_forge", "mayan", "forge",
                "工具装备类 1-2个/小时 (玛雅黑曜石战锤/斧/镐/铲/锄)",
                hourly, 1, 2, 1, ShopRestockMode.PICK_EACH_RANDOM, mayanGear
        ));
        registerProfile(map, new ShopProfile(
                "mayan_armoury", "mayan", "armoury",
                "工具装备类 1-2个/小时 (玛雅黑曜石战锤/斧/镐/铲/锄)",
                hourly, 1, 2, 1, ShopRestockMode.PICK_EACH_RANDOM, mayanGear
        ));
        List<ShopGoodSpec> mayanFoods = List.of(
                ShopGoodSpec.food("wah", Material.BREAD),
                ShopGoodSpec.food("cacauhaa", Material.HONEY_BOTTLE)
        );
        for (String bType : List.of("kitchen", "tavern", "farm")) {
            registerProfile(map, new ShopProfile(
                    "mayan_" + bType, "mayan", bType,
                    "食物类 6-10个/小时 (玛雅玉米卷饼/秘制热可可)",
                    hourly, 6, 10, 32, ShopRestockMode.SPLIT_ACROSS_ALL, mayanFoods
            ));
        }

        // ==================== 因纽特 (Inuit) ====================
        List<ShopGoodSpec> inuitGear = List.of(
                ShopGoodSpec.gear("inuittrident", Material.TRIDENT, "§b⚔ 因纽特极地鱼叉", List.of("§7因纽特猎手出品")),
                ShopGoodSpec.gear("inuitbow", Material.BOW, "§b⚔ 因纽特猎弓", List.of("§7因纽特猎手出品")),
                ShopGoodSpec.gear("furhelmet", Material.LEATHER_HELMET, "§b🛡 极地毛皮帽", List.of("§7因纽特猎手出品")),
                ShopGoodSpec.gear("furplate", Material.LEATHER_CHESTPLATE, "§b🛡 极地毛皮大衣", List.of("§7因纽特猎手出品")),
                ShopGoodSpec.gear("furlegs", Material.LEATHER_LEGGINGS, "§b🛡 极地毛皮护腿", List.of("§7因纽特猎手出品")),
                ShopGoodSpec.gear("furboots", Material.LEATHER_BOOTS, "§b🛡 极地毛皮雪靴", List.of("§7因纽特猎手出品"))
        );
        for (String bType : List.of("hunter", "forge", "armoury")) {
            registerProfile(map, new ShopProfile(
                    "inuit_" + bType, "inuit", bType,
                    "装备类 1-2个/小时 (因纽特极地鱼叉/猎弓/毛皮防寒套装)",
                    hourly, 1, 2, 1, ShopRestockMode.PICK_EACH_RANDOM, inuitGear
            ));
        }
        List<ShopGoodSpec> inuitFoods = List.of(
                ShopGoodSpec.food("inuitmeatystew", Material.COOKED_BEEF),
                ShopGoodSpec.food("inuitbearstew", Material.COOKED_MUTTON),
                ShopGoodSpec.food("inuitpotatostew", Material.BAKED_POTATO)
        );
        for (String bType : List.of("kitchen", "tavern", "smokehouse")) {
            registerProfile(map, new ShopProfile(
                    "inuit_" + bType, "inuit", bType,
                    "食物类 6-10个/小时 (因纽特浓肉炖菜/熊肉炖锅/极地土豆炖菜)",
                    hourly, 6, 10, 32, ShopRestockMode.SPLIT_ACROSS_ALL, inuitFoods
            ));
        }
        List<ShopGoodSpec> inuitBlocks = List.of(
                ShopGoodSpec.block("ice_brick", Material.PACKED_ICE),
                ShopGoodSpec.block("snow_brick", Material.SNOW_BLOCK),
                ShopGoodSpec.block("sod_spruce", Material.SPRUCE_PLANKS)
        );
        for (String bType : List.of("carver", "builder")) {
            registerProfile(map, new ShopProfile(
                    "inuit_" + bType, "inuit", bType,
                    "装饰方块类 64个/小时 (冰砖/雪砖/极地云杉草皮)",
                    hourly, 64, 64, 64, ShopRestockMode.PICK_ONE_STACK, inuitBlocks
            ));
        }

        // ==================== 塞尔柱 (Seljuk) ====================
        List<ShopGoodSpec> seljukFoods = List.of(
                ShopGoodSpec.food("pide", Material.BREAD),
                ShopGoodSpec.food("lokum", Material.COOKIE)
        );
        for (String bType : List.of("bazaar", "bakery", "tavern", "kitchen")) {
            registerProfile(map, new ShopProfile(
                    "seljuk_" + bType, "seljuk", bType,
                    "食物类 6-10个/小时 (塞尔柱烤饼/土耳其软糖)",
                    hourly, 6, 10, 32, ShopRestockMode.SPLIT_ACROSS_ALL, seljukFoods
            ));
        }
        List<ShopGoodSpec> seljukGear = List.of(
                ShopGoodSpec.gear("seljuk_scimitar", Material.IRON_SWORD, "§b⚔ 塞尔柱弯刀", List.of("§7塞尔柱军械坊出品")),
                ShopGoodSpec.gear("seljuk_bow", Material.BOW, "§b⚔ 塞尔柱复合弓", List.of("§7塞尔柱军械坊出品")),
                ShopGoodSpec.gear("seljuk_helmet", Material.IRON_HELMET, "§b🛡 塞尔柱鳞甲头盔", List.of("§7塞尔柱军械坊出品")),
                ShopGoodSpec.gear("seljuk_chestplate", Material.IRON_CHESTPLATE, "§b🛡 塞尔柱鳞甲胸甲", List.of("§7塞尔柱军械坊出品")),
                ShopGoodSpec.gear("seljuk_leggings", Material.IRON_LEGGINGS, "§b🛡 塞尔柱鳞甲护腿", List.of("§7塞尔柱军械坊出品")),
                ShopGoodSpec.gear("seljuk_boots", Material.IRON_BOOTS, "§b🛡 塞尔柱鳞甲战靴", List.of("§7塞尔柱军械坊出品"))
        );
        for (String bType : List.of("forge", "armoury")) {
            registerProfile(map, new ShopProfile(
                    "seljuk_" + bType, "seljuk", bType,
                    "装备类 1-2个/小时 (塞尔柱弯刀/复合弓/重装鳞甲套装)",
                    hourly, 1, 2, 1, ShopRestockMode.PICK_EACH_RANDOM, seljukGear
            ));
        }
        List<ShopGoodSpec> seljukBlocks = List.of(
                ShopGoodSpec.block("mud_brick_smooth", Material.MUD_BRICKS),
                ShopGoodSpec.block("mud_brick_seljuk_decorated", Material.SANDSTONE),
                ShopGoodSpec.block("mud_brick_seljuk_ornamented", Material.CHISELED_SANDSTONE),
                ShopGoodSpec.block("chiseled_plaster_light_blue", Material.LIGHT_BLUE_TERRACOTTA),
                ShopGoodSpec.block("plaster_bricks_light_blue", Material.LIGHT_BLUE_CONCRETE)
        );
        for (String bType : List.of("mason", "sculptor")) {
            registerProfile(map, new ShopProfile(
                    "seljuk_" + bType, "seljuk", bType,
                    "装饰方块类 64个/小时 (塞尔柱平滑泥砖/雕花浅蓝灰泥砖)",
                    hourly, 64, 64, 64, ShopRestockMode.PICK_ONE_STACK, seljukBlocks
            ));
        }

        return Collections.unmodifiableMap(map);
    }

    private static ShopProfile getShopProfile(String blueprintId) {
        if (blueprintId == null || blueprintId.isBlank()) {
            return null;
        }
        return SHOP_PROFILES.get(blueprintId.trim().toLowerCase(Locale.ROOT));
    }

    private static boolean hasShopProfile(String blueprintId) {
        return getShopProfile(blueprintId) != null;
    }

    private static String getShopRateDescription(String blueprintId) {
        ShopProfile profile = getShopProfile(blueprintId);
        return profile != null ? profile.rateDescription() : "";
    }

    private static boolean isSameShopFootprint(ShopBuildingRecord a, String blueprintId, String world,
                                               int minX, int minY, int minZ, int maxX, int maxY, int maxZ) {
        return a != null
                && a.blueprintId().equalsIgnoreCase(blueprintId)
                && a.world().equalsIgnoreCase(world)
                && a.minX() == minX && a.minY() == minY && a.minZ() == minZ
                && a.maxX() == maxX && a.maxY() == maxY && a.maxZ() == maxZ;
    }

    private ShopBuildingRecord findDuplicateShopByFootprint(String excludeId, String blueprintId, String world,
                                                            int minX, int minY, int minZ, int maxX, int maxY, int maxZ) {
        for (ShopBuildingRecord rec : shopBuildings.values()) {
            if (excludeId != null && rec.id().equals(excludeId)) {
                continue;
            }
            if (isSameShopFootprint(rec, blueprintId, world, minX, minY, minZ, maxX, maxY, maxZ)) {
                return rec;
            }
        }
        return null;
    }

    private int removeShopBuildingsForDemolishedRegion(ProtectedRegion region) {
        if (region == null) {
            return 0;
        }
        int removed = 0;
        if (shopBuildings.remove(region.id()) != null) {
            removed++;
        }
        for (ShopBuildingRecord rec : new ArrayList<>(shopBuildings.values())) {
            if (!rec.world().equalsIgnoreCase(region.world())) {
                continue;
            }
            boolean overlaps = rec.minX() <= region.maxX() && rec.maxX() >= region.minX()
                    && rec.minY() <= region.maxY() && rec.maxY() >= region.minY()
                    && rec.minZ() <= region.maxZ() && rec.maxZ() >= region.minZ();
            if (overlaps && shopBuildings.remove(rec.id(), rec)) {
                removed++;
            }
        }
        return removed;
    }

    private boolean handleMillShopCommand(CommandSender sender, String[] args) {
        if (!hasPrivilegedSenderAccess(sender, "geminicat.millshop.use")) {
            sender.sendMessage("§6[MillShop] §cFAILED: no_permission | 你没有权限使用 /millshop。");
            return true;
        }
        if (args.length == 0 || "list".equalsIgnoreCase(args[0]) || "status".equalsIgnoreCase(args[0])) {
            long available = cachedCatalog.stream().map(BlueprintSummary::id).distinct()
                    .filter(GeminiVillageWandPlugin::hasShopProfile).count();
            sender.sendMessage("§6[MillShop] §f已登记多文化商铺/工坊建筑: §a" + shopBuildings.size()
                    + " §7(当前目录有 " + available + " 种商铺蓝图，按配置周期自动向屋内箱子补货)");
            long now = System.currentTimeMillis();
            for (ShopBuildingRecord rec : shopBuildings.values()) {
                ShopProfile profile = getShopProfile(rec.blueprintId());
                String rateDesc = getShopRateDescription(rec.blueprintId());
                String cultureLabel = profile != null ? profile.culture() : "unsupported";
                long intervalMs = profile != null ? profile.restockIntervalMs() : SHOP_RESTOCK_INTERVAL_MS;
                String nextStr;
                if (profile == null) {
                    nextStr = "§c未配置商铺蓝图";
                } else if (rec.lastRestockAtMs() <= 0L) {
                    nextStr = "§e等待首次补货";
                } else {
                    long elapsed = Math.max(0L, now - rec.lastRestockAtMs());
                    long remMs = Math.max(0L, intervalMs - elapsed);
                    long remMin = (remMs + 59_999L) / 60_000L;
                    nextStr = remMs == 0L ? "§a即将补货" : ("§b约 " + remMin + " 分钟后");
                }
                sender.sendMessage("§7 - §e" + rec.id() + " §f(" + rec.name() + ", " + rec.blueprintId() + " / " + cultureLabel
                        + ") [" + rec.world() + ": " + rec.minX() + "," + rec.minY() + "," + rec.minZ() + " ~ "
                        + rec.maxX() + "," + rec.maxY() + "," + rec.maxZ()
                        + "] | §6" + (rateDesc.isBlank() ? "无补货配置" : rateDesc) + " §7| 下次补货: " + nextStr);
            }
            return true;
        }

        String sub = args[0].toLowerCase(Locale.ROOT);
        if ("register".equals(sub)) {
            if (args.length < 10) {
                sender.sendMessage("§6[MillShop] §cFAILED: invalid_usage | 用法: /millshop register <id> <blueprintId> <world> <minX> <minY> <minZ> <maxX> <maxY> <maxZ> [name...]");
                return true;
            }
            try {
                String id = args[1].trim();
                String blueprintId = args[2].trim().toLowerCase(Locale.ROOT);
                ShopProfile profile = getShopProfile(blueprintId);
                if (profile == null) {
                    sender.sendMessage("§6[MillShop] §cFAILED: unsupported_shop_building | 蓝图 §e" + blueprintId + " §c不是已配置的商铺/工坊建筑，未登记补货。");
                    return true;
                }
                String world = args[3].trim();
                int x1 = Integer.parseInt(args[4]);
                int y1 = Integer.parseInt(args[5]);
                int z1 = Integer.parseInt(args[6]);
                int x2 = Integer.parseInt(args[7]);
                int y2 = Integer.parseInt(args[8]);
                int z2 = Integer.parseInt(args[9]);
                int minX = Math.min(x1, x2);
                int minY = Math.min(y1, y2);
                int minZ = Math.min(z1, z2);
                int maxX = Math.max(x1, x2);
                int maxY = Math.max(y1, y2);
                int maxZ = Math.max(z1, z2);
                String name = id;
                if (args.length >= 11) {
                    name = String.join(" ", java.util.Arrays.copyOfRange(args, 10, args.length)).trim();
                }

                // 重复登记去重：同 ID 或同位置同蓝图均幂等更新，绝不重复登记或二次补货
                ShopBuildingRecord existing = shopBuildings.get(id);
                boolean deduplicated = false;
                if (existing == null) {
                    ShopBuildingRecord dup = findDuplicateShopByFootprint(id, blueprintId, world, minX, minY, minZ, maxX, maxY, maxZ);
                    if (dup != null) {
                        existing = dup;
                        id = dup.id();
                        deduplicated = true;
                    }
                }
                long lastRestock = existing != null ? existing.lastRestockAtMs() : 0L;
                ShopBuildingRecord rec = new ShopBuildingRecord(
                        id,
                        blueprintId,
                        name,
                        world,
                        minX,
                        minY,
                        minZ,
                        maxX,
                        maxY,
                        maxZ,
                        lastRestock
                );
                shopBuildings.put(id, rec);
                saveShopBuildings();

                if (existing == null && lastRestock == 0L) {
                    RestockResult res = tryRestockShopBuilding(rec, System.currentTimeMillis());
                    if (res.ok && res.itemsPlaced > 0) {
                        sender.sendMessage("§6[MillShop] §aOK: 已登记商铺 §e" + id + " §7(" + profile.culture() + "/" + profile.buildingType()
                                + ") §a并完成首次补货 (" + res.itemsPlaced + " 件物品写入 " + res.containersFound + " 个容器)。");
                    } else if (res.ok) {
                        sender.sendMessage("§6[MillShop] §eOK_PENDING: 已登记商铺 §e" + id + " §7(" + profile.culture() + "/" + profile.buildingType()
                                + ")，容器已满未覆盖玩家物品 (" + res.reason + ")。");
                    } else {
                        sender.sendMessage("§6[MillShop] §aOK_PENDING: 已登记商铺 §e" + id + " §7(" + profile.culture() + "/" + profile.buildingType()
                                + "，待区块或箱子就绪后自动首次补货: " + res.reason + ")。");
                    }
                } else {
                    sender.sendMessage("§6[MillShop] §aOK_UPDATED: 已" + (deduplicated ? "去重并" : "") + "更新商铺 §e" + id
                            + " §7(" + profile.culture() + "/" + profile.buildingType() + "，保留原补货周期不重复补货)。");
                }
            } catch (NumberFormatException ex) {
                sender.sendMessage("§6[MillShop] §cFAILED: invalid_coordinates | 坐标参数必须是整数。");
            }
            return true;
        }

        if ("restock".equals(sub)) {
            long now = System.currentTimeMillis();
            if (args.length >= 2) {
                String id = args[1].trim();
                ShopBuildingRecord rec = shopBuildings.get(id);
                if (rec == null) {
                    sender.sendMessage("§6[MillShop] §cFAILED: not_found | 未找到已登记商铺: " + id);
                    return true;
                }
                ShopProfile profile = getShopProfile(rec.blueprintId());
                if (profile == null) {
                    sender.sendMessage("§6[MillShop] §cFAILED: unsupported_shop_building | 建筑 §e" + rec.name()
                            + " §c(" + rec.blueprintId() + ") 不是已配置的商铺/工坊建筑，无法补货。");
                    return true;
                }
                RestockResult res = tryRestockShopBuilding(rec, now);
                if (res.ok && res.itemsPlaced > 0) {
                    sender.sendMessage("§6[MillShop] §aOK: 已为 §e" + rec.name() + " §7(" + profile.culture() + ") §a补货 §e"
                            + res.itemsPlaced + " §a件物品 (容器 " + res.containersFound + " 个)。");
                } else if (res.ok) {
                    sender.sendMessage("§6[MillShop] §eSKIPPED: " + res.reason + " | 建筑 §e" + rec.name()
                            + " §e箱子已满或已达上限，本次补充 0 件 (容器 " + res.containersFound + " 个，未覆盖玩家物品)。");
                } else {
                    sender.sendMessage("§6[MillShop] §cFAILED: " + res.reason + " | 未能为 §e" + rec.name() + " §c补货。");
                }
                return true;
            }
            int okCount = 0;
            int skippedCount = 0;
            int totalItems = 0;
            for (ShopBuildingRecord rec : new ArrayList<>(shopBuildings.values())) {
                RestockResult res = tryRestockShopBuilding(rec, now);
                if (res.ok && res.itemsPlaced > 0) {
                    okCount++;
                    totalItems += res.itemsPlaced;
                } else if (res.ok) {
                    skippedCount++;
                }
            }
            sender.sendMessage("§6[MillShop] §aOK: 已完成全部商铺手动补货: §e" + okCount + "/" + shopBuildings.size()
                    + " §a座建筑补充了 §e" + totalItems + " §a件物品" + (skippedCount > 0 ? " §7(另有 " + skippedCount + " 座箱子已满跳过)" : "") + "。");
            return true;
        }

        if ("remove".equals(sub) && args.length >= 2) {
            String targetId = args[1].trim();
            ShopBuildingRecord removed = shopBuildings.remove(targetId);
            if (removed != null) {
                saveShopBuildings();
                sender.sendMessage("§6[MillShop] §aOK: 已移除商铺记录 §e" + targetId);
            } else {
                sender.sendMessage("§6[MillShop] §cFAILED: not_found | 未找到商铺记录 " + targetId);
            }
            return true;
        }

        sender.sendMessage("§6[MillShop] §cFAILED: invalid_usage | 用法: /millshop <list|status|register|restock|remove>");
        return true;
    }

    private void tickShopRestocks() {
        if (shopBuildings.isEmpty()) {
            return;
        }
        long now = System.currentTimeMillis();
        boolean anyUpdated = false;
        for (ShopBuildingRecord rec : new ArrayList<>(shopBuildings.values())) {
            ShopProfile profile = getShopProfile(rec.blueprintId());
            if (profile == null) {
                continue;
            }
            long intervalMs = Math.max(60_000L, profile.restockIntervalMs());
            if (rec.lastRestockAtMs() == 0L || (now - rec.lastRestockAtMs()) >= intervalMs) {
                RestockResult res = tryRestockShopBuilding(rec, now, true);
                if (res.ok()) {
                    anyUpdated = true;
                }
            }
        }
        if (anyUpdated) {
            saveShopBuildings();
        }
    }

    private record RestockResult(boolean ok, int containersFound, int itemsPlaced, String reason) {
    }

    private RestockResult tryRestockShopBuilding(ShopBuildingRecord rec, long nowMs) {
        return tryRestockShopBuilding(rec, nowMs, false);
    }

    private RestockResult tryRestockShopBuilding(ShopBuildingRecord rec, long nowMs, boolean deferSave) {
        ShopProfile profile = rec != null ? getShopProfile(rec.blueprintId()) : null;
        if (rec == null || profile == null) {
            return new RestockResult(false, 0, 0, "unsupported_shop_building");
        }
        World world = Bukkit.getWorld(rec.world());
        if (world == null) {
            return new RestockResult(false, 0, 0, "world_not_loaded");
        }
        int minChunkX = rec.minX() >> 4;
        int maxChunkX = rec.maxX() >> 4;
        int minChunkZ = rec.minZ() >> 4;
        int maxChunkZ = rec.maxZ() >> 4;
        for (int cx = minChunkX; cx <= maxChunkX; cx++) {
            for (int cz = minChunkZ; cz <= maxChunkZ; cz++) {
                if (!world.isChunkLoaded(cx, cz)) {
                    return new RestockResult(false, 0, 0, "chunks_not_loaded");
                }
            }
        }

        List<Inventory> containers = findContainersInBox(world, rec.minX(), rec.minY(), rec.minZ(), rec.maxX(), rec.maxY(), rec.maxZ());
        if (containers.isEmpty()) {
            return new RestockResult(false, 0, 0, "no_containers_in_box");
        }

        List<ItemStack> goods = generateShopRestockItems(profile);
        if (goods.isEmpty()) {
            return new RestockResult(false, containers.size(), 0, "no_goods_generated");
        }

        int placedCount = 0;
        int rrIndex = 0;
        for (ItemStack stack : goods) {
            if (stack == null || stack.getType() == Material.AIR || stack.getAmount() <= 0) {
                continue;
            }
            int added = insertStackSafelyAcrossContainers(containers, stack.clone(), rrIndex, profile.maxStackPerSlot());
            placedCount += added;
            rrIndex = (rrIndex + 1) % containers.size();
        }

        ShopBuildingRecord updated = new ShopBuildingRecord(
                rec.id(),
                rec.blueprintId(),
                rec.name(),
                rec.world(),
                rec.minX(),
                rec.minY(),
                rec.minZ(),
                rec.maxX(),
                rec.maxY(),
                rec.maxZ(),
                nowMs
        );
        shopBuildings.put(rec.id(), updated);
        if (!deferSave) {
            saveShopBuildings();
        }
        if (placedCount > 0) {
            getLogger().info("[MillShop] Restocked " + rec.id() + " (" + rec.blueprintId() + " / " + profile.culture()
                    + "): +" + placedCount + " items across " + containers.size() + " container(s).");
        }
        return new RestockResult(true, containers.size(), placedCount, placedCount > 0 ? "ok" : "containers_full_skipped");
    }

    private static List<Inventory> findContainersInBox(World world, int minX, int minY, int minZ, int maxX, int maxY, int maxZ) {
        List<Inventory> result = new ArrayList<>();
        Set<Location> seen = new HashSet<>();
        for (int y = minY; y <= maxY; y++) {
            for (int x = minX; x <= maxX; x++) {
                for (int z = minZ; z <= maxZ; z++) {
                    Block blk = world.getBlockAt(x, y, z);
                    Material mat = blk.getType();
                    if (mat != Material.CHEST && mat != Material.TRAPPED_CHEST && mat != Material.BARREL) {
                        continue;
                    }
                    BlockState state = blk.getState();
                    if (!(state instanceof Container container)) {
                        continue;
                    }
                    Inventory inv = container.getInventory();
                    Location keyLoc = null;
                    if (inv instanceof DoubleChestInventory dci) {
                        keyLoc = dci.getLeftSide().getLocation();
                    }
                    if (keyLoc == null) {
                        keyLoc = inv.getLocation();
                    }
                    if (keyLoc == null) {
                        keyLoc = blk.getLocation();
                    }
                    if (seen.add(keyLoc)) {
                        result.add(inv);
                    }
                }
            }
        }
        return result;
    }

    private static int countEmptySlots(Inventory inv) {
        int empty = 0;
        for (int i = 0; i < inv.getSize(); i++) {
            ItemStack cur = inv.getItem(i);
            if (cur == null || cur.getType() == Material.AIR || cur.getAmount() <= 0) {
                empty++;
            }
        }
        return empty;
    }

    private static int insertStackSafelyAcrossContainers(List<Inventory> containers, ItemStack stack, int startIndex, int maxStackPerSlot) {
        int remaining = stack.getAmount();
        int maxStack = Math.max(1, Math.min(stack.getMaxStackSize(), Math.max(1, maxStackPerSlot)));
        int totalInserted = 0;
        int n = containers.size();

        // 1) 仅向已有的同类商铺堆叠补齐至槽位上限，绝不覆盖任何玩家物品
        for (int offset = 0; offset < n && remaining > 0; offset++) {
            Inventory inv = containers.get((startIndex + offset) % n);
            for (int slot = 0; slot < inv.getSize() && remaining > 0; slot++) {
                ItemStack existing = inv.getItem(slot);
                if (existing == null || existing.getType() == Material.AIR) {
                    continue;
                }
                if (existing.getAmount() < maxStack && existing.isSimilar(stack)) {
                    int space = maxStack - existing.getAmount();
                    int add = Math.min(remaining, space);
                    existing.setAmount(existing.getAmount() + add);
                    inv.setItem(slot, existing);
                    remaining -= add;
                    totalInserted += add;
                }
            }
        }

        // 2) 仅在箱子至少保留 2 个空槽时写入空槽，防止把玩家箱子彻底塞满
        for (int offset = 0; offset < n && remaining > 0; offset++) {
            Inventory inv = containers.get((startIndex + offset) % n);
            while (remaining > 0 && countEmptySlots(inv) >= 2) {
                int emptySlot = -1;
                for (int slot = 0; slot < inv.getSize(); slot++) {
                    ItemStack cur = inv.getItem(slot);
                    if (cur == null || cur.getType() == Material.AIR || cur.getAmount() <= 0) {
                        emptySlot = slot;
                        break;
                    }
                }
                if (emptySlot < 0) {
                    break;
                }
                int add = Math.min(remaining, maxStack);
                ItemStack piece = stack.clone();
                piece.setAmount(add);
                inv.setItem(emptySlot, piece);
                remaining -= add;
                totalInserted += add;
            }
        }
        return totalInserted;
    }

    private List<ItemStack> generateShopRestockItems(ShopProfile profile) {
        List<ItemStack> items = new ArrayList<>();
        if (profile == null || profile.goods() == null || profile.goods().isEmpty()) {
            return items;
        }
        ThreadLocalRandom rnd = ThreadLocalRandom.current();
        int minAmt = Math.max(1, profile.minItems());
        int maxAmt = Math.max(minAmt, profile.maxItems());
        int rolledTotal = minAmt == maxAmt ? minAmt : rnd.nextInt(minAmt, maxAmt + 1);
        List<ShopGoodSpec> goods = profile.goods();

        switch (profile.mode()) {
            case PICK_EACH_RANDOM -> {
                for (int i = 0; i < rolledTotal; i++) {
                    ShopGoodSpec spec = goods.get(rnd.nextInt(goods.size()));
                    addShopGoodSpec(items, spec, 1);
                }
            }
            case SPLIT_ACROSS_ALL -> {
                int[] parts = splitCountAcross(rolledTotal, goods.size(), rnd);
                for (int i = 0; i < goods.size(); i++) {
                    if (parts[i] > 0) {
                        addShopGoodSpec(items, goods.get(i), parts[i]);
                    }
                }
            }
            case PICK_ONE_STACK -> {
                ShopGoodSpec spec = goods.get(rnd.nextInt(goods.size()));
                addShopGoodSpec(items, spec, rolledTotal);
            }
        }
        return items;
    }

    private void addShopGoodSpec(List<ItemStack> out, ShopGoodSpec spec, int count) {
        if (spec == null || count <= 0) {
            return;
        }
        switch (spec.kind()) {
            case MILL_GEAR -> {
                MillGearDef def = millGearById.get(spec.registryId().toLowerCase(Locale.ROOT));
                for (int i = 0; i < count; i++) {
                    if (def != null) {
                        out.add(createMillGearItem(def, 1));
                    } else if (spec.customDisplayName() != null && !spec.customDisplayName().isBlank()) {
                        out.add(createNamedItem(spec.fallbackMaterial(), 1, spec.customDisplayName(), spec.customLore()));
                    } else {
                        out.add(new ItemStack(spec.fallbackMaterial(), 1));
                    }
                }
            }
            case MILL_FOOD -> addMillFoodOrFallback(out, spec.registryId(), spec.fallbackMaterial(), count);
            case MILL_BLOCK -> addMillBlockOrFallback(out, spec.registryId(), spec.fallbackMaterial(), count);
            case NAMED_VANILLA -> out.add(createNamedItem(spec.fallbackMaterial(), count, spec.customDisplayName(), spec.customLore()));
            case VANILLA -> out.add(new ItemStack(spec.fallbackMaterial(), count));
        }
    }

    private static int[] splitCountAcross(int total, int buckets, ThreadLocalRandom rnd) {
        int[] counts = new int[buckets];
        for (int i = 0; i < total; i++) {
            counts[rnd.nextInt(buckets)]++;
        }
        return counts;
    }

    private void addMillFoodOrFallback(List<ItemStack> out, String foodId, Material fallbackMat, int count) {
        if (count <= 0) {
            return;
        }
        MillFoodDef def = millFoodsById.get(foodId);
        if (def != null) {
            if (def.maxUses > 1) {
                for (int i = 0; i < count; i++) {
                    out.add(createMillFoodItem(def, 1));
                }
            } else {
                out.add(createMillFoodItem(def, count));
            }
        } else {
            out.add(new ItemStack(fallbackMat, count));
        }
    }

    private void addMillBlockOrFallback(List<ItemStack> out, String blockId, Material fallbackMat, int count) {
        if (count <= 0) {
            return;
        }
        MillBlockDef def = millBlocksById.get(blockId);
        if (def != null) {
            out.add(createMillBlockItem(def, count));
        } else {
            out.add(new ItemStack(fallbackMat, count));
        }
    }

    private static ItemStack createNamedItem(Material mat, int count, String name, List<String> lore) {
        ItemStack stack = new ItemStack(mat, count);
        ItemMeta meta = stack.getItemMeta();
        if (meta != null) {
            meta.setDisplayName(name);
            if (lore != null && !lore.isEmpty()) {
                meta.setLore(lore);
            }
            stack.setItemMeta(meta);
        }
        return stack;
    }

    private void loadShopBuildings() {
        shopBuildings.clear();
        if (shopBuildingsFile == null || !shopBuildingsFile.exists()) {
            saveShopBuildings();
            return;
        }
        boolean cleanedDuplicates = false;
        try {
            String raw = Files.readString(shopBuildingsFile.toPath(), StandardCharsets.UTF_8);
            JsonElement rootEl = JsonParser.parseString(raw);
            if (!rootEl.isJsonObject()) {
                return;
            }
            JsonObject root = rootEl.getAsJsonObject();
            if (hasNonNull(root, "buildings") && root.get("buildings").isJsonArray()) {
                for (JsonElement el : root.getAsJsonArray("buildings")) {
                    if (!el.isJsonObject()) {
                        continue;
                    }
                    try {
                        JsonObject o = el.getAsJsonObject();
                        String id = hasNonNull(o, "id") ? o.get("id").getAsString().trim() : "";
                        String blueprintId = hasNonNull(o, "blueprintId") ? o.get("blueprintId").getAsString().trim().toLowerCase(Locale.ROOT) : "";
                        if (id.isBlank() || blueprintId.isBlank()
                                || !hasNonNull(o, "minX") || !hasNonNull(o, "minY") || !hasNonNull(o, "minZ")
                                || !hasNonNull(o, "maxX") || !hasNonNull(o, "maxY") || !hasNonNull(o, "maxZ")) {
                            continue;
                        }
                        if (!hasShopProfile(blueprintId)) {
                            getLogger().warning("[MillShop] Skipping unsupported shop building on load: " + id + " (" + blueprintId + ")");
                            cleanedDuplicates = true;
                            continue;
                        }
                        String name = hasNonNull(o, "name") ? o.get("name").getAsString() : id;
                        String world = hasNonNull(o, "world") ? o.get("world").getAsString() : "world";
                        int minX = Math.min(o.get("minX").getAsInt(), o.get("maxX").getAsInt());
                        int minY = Math.min(o.get("minY").getAsInt(), o.get("maxY").getAsInt());
                        int minZ = Math.min(o.get("minZ").getAsInt(), o.get("maxZ").getAsInt());
                        int maxX = Math.max(o.get("minX").getAsInt(), o.get("maxX").getAsInt());
                        int maxY = Math.max(o.get("minY").getAsInt(), o.get("maxY").getAsInt());
                        int maxZ = Math.max(o.get("minZ").getAsInt(), o.get("maxZ").getAsInt());
                        long lastRestockAtMs = hasNonNull(o, "lastRestockAtMs") ? o.get("lastRestockAtMs").getAsLong() : 0L;

                        // 加载期幂等去重：同 ID 或同空间框同蓝图仅保留最新补货记录
                        ShopBuildingRecord dup = findDuplicateShopByFootprint(id, blueprintId, world, minX, minY, minZ, maxX, maxY, maxZ);
                        if (dup != null) {
                            cleanedDuplicates = true;
                            if (lastRestockAtMs > dup.lastRestockAtMs()) {
                                shopBuildings.put(dup.id(), new ShopBuildingRecord(
                                        dup.id(), blueprintId, name, world, minX, minY, minZ, maxX, maxY, maxZ, lastRestockAtMs
                                ));
                            }
                            continue;
                        }
                        ShopBuildingRecord existing = shopBuildings.get(id);
                        if (existing != null) {
                            cleanedDuplicates = true;
                            long keepRestock = Math.max(existing.lastRestockAtMs(), lastRestockAtMs);
                            shopBuildings.put(id, new ShopBuildingRecord(id, blueprintId, name, world, minX, minY, minZ, maxX, maxY, maxZ, keepRestock));
                        } else {
                            shopBuildings.put(id, new ShopBuildingRecord(id, blueprintId, name, world, minX, minY, minZ, maxX, maxY, maxZ, lastRestockAtMs));
                        }
                    } catch (Exception entryEx) {
                        getLogger().warning("Skipping malformed shop building entry: " + entryEx.getMessage());
                    }
                }
            }
            if (cleanedDuplicates) {
                saveShopBuildings();
            }
        } catch (Exception ex) {
            getLogger().warning("Failed to load shop_buildings.json: " + ex.getMessage());
        }
    }

    private void saveShopBuildings() {
        saveShopBuildings(false);
    }

    private void saveShopBuildings(boolean forceSync) {
        if (shopBuildingsFile == null) {
            return;
        }
        JsonObject root = new JsonObject();
        JsonArray arr = new JsonArray();
        for (ShopBuildingRecord rec : shopBuildings.values()) {
            JsonObject o = new JsonObject();
            o.addProperty("id", rec.id());
            o.addProperty("blueprintId", rec.blueprintId());
            o.addProperty("name", rec.name());
            o.addProperty("world", rec.world());
            o.addProperty("minX", rec.minX());
            o.addProperty("minY", rec.minY());
            o.addProperty("minZ", rec.minZ());
            o.addProperty("maxX", rec.maxX());
            o.addProperty("maxY", rec.maxY());
            o.addProperty("maxZ", rec.maxZ());
            o.addProperty("lastRestockAtMs", rec.lastRestockAtMs());
            arr.add(o);
        }
        root.add("buildings", arr);
        writeJsonFileAtomically(shopBuildingsFile, gson.toJson(root), "shop_buildings.json", forceSync);
    }

    private record MillBlockDef(String id, String zhName, String culture, Instrument instrument, int note) {
    }

    private record FoodEffectDef(String type, int durationTicks, int amplifier) {
    }

    private record MillFoodDef(
            String id,
            String zhName,
            String culture,
            String kind,
            int nutrition,
            float saturation,
            int maxUses,
            boolean alcoholic,
            List<FoodEffectDef> effects,
            String description
    ) {
    }

    private record GearEnchantDef(String type, int level) {
    }

    private record MillGearDef(
            String id,
            String zhName,
            String culture,
            String category,
            String slot,
            Material material,
            String equipmentAsset,
            List<GearEnchantDef> enchants,
            String description
    ) {
    }

    private boolean isMillenaireCustomBlock(Block b) {
        if (b == null || b.getType() != Material.NOTE_BLOCK) {
            return false;
        }
        if (!(b.getBlockData() instanceof NoteBlock nb)) {
            return false;
        }
        return nb.isPowered() && MILLENAIRE_INSTRUMENTS.contains(nb.getInstrument());
    }

    private static boolean hasPrivilegedSenderAccess(CommandSender sender, String perm) {
        return sender instanceof ConsoleCommandSender || sender.isOp() || sender.hasPermission(perm);
    }

    private boolean handleMillBlockCommand(CommandSender sender, String[] args) {
        if (!hasPrivilegedSenderAccess(sender, "geminicat.millblock.use")) {
            sender.sendMessage("§c你没有权限使用 /millblock。");
            return true;
        }
        if (args.length < 2) {
            sender.sendMessage("§e用法: /millblock <player> <millBlockId|sample_pack> [count]");
            return true;
        }
        Player target = Bukkit.getPlayerExact(args[0]);
        if (target == null) {
            target = Bukkit.getPlayer(args[0]);
        }
        if (target == null) {
            sender.sendMessage("§c找不到在线玩家: " + args[0]);
            return true;
        }
        String blockArg = args[1].trim().toLowerCase(Locale.ROOT);
        int count = 16;
        if (args.length >= 3) {
            try {
                count = Math.max(1, Math.min(64, Integer.parseInt(args[2].trim())));
            } catch (NumberFormatException ex) {
                sender.sendMessage("§c数量必须是 1~64 的整数。");
                return true;
            }
        } else if (!"sample_pack".equals(blockArg)) {
            count = 1;
        }

        if ("sample_pack".equals(blockArg)) {
            giveMillBlockSamplePack(target, count);
            sender.sendMessage("§6[千年建材] §a已向 " + target.getName() + " 发放 5 种千年村庄代表建材 x" + count + "。");
            return true;
        }

        MillBlockDef def = millBlocksById.get(blockArg);
        if (def == null) {
            sender.sendMessage("§c未知千年方块 ID: " + args[1]);
            return true;
        }
        giveItemOrDrop(target, createMillBlockItem(def, count));
        sender.sendMessage("§6[千年建材] §a已发放 §e" + def.zhName + " §7x" + count + " §a给 " + target.getName() + "。");
        return true;
    }

    private boolean handleMillFoodCommand(CommandSender sender, String[] args) {
        if (!hasPrivilegedSenderAccess(sender, "geminicat.millfood.use")) {
            sender.sendMessage("§c你没有权限使用 /millfood。");
            return true;
        }
        if (args.length == 0 || args.length > 3) {
            sender.sendMessage("§e用法: /millfood <player> <foodId|random> [count] 或 /millfood <foodId|random> [count] [player]");
            return true;
        }
        if (millFoods.isEmpty()) {
            sender.sendMessage("§c千年美食目录未加载。");
            return true;
        }
        // 第二项明确为菜名时始终优先旧格式，即使玩家恰好与菜同名。
        String first = args[0].toLowerCase(Locale.ROOT);
        String second = args.length > 1 ? args[1].toLowerCase(Locale.ROOT) : "";
        boolean foodFirst = args.length == 1 || (("random".equals(first) || millFoodsById.containsKey(first))
                && !"random".equals(second) && !millFoodsById.containsKey(second));
        String foodArg = foodFirst ? first : second;
        String quantity = null;
        String recipient = sender.getName();
        if (!foodFirst) {
            recipient = args[0];
            if (args.length == 3) quantity = args[2];
        } else if (args.length == 3) {
            quantity = args[1];
            recipient = args[2];
        } else if (args.length == 2) {
            if (second.matches("[+-]?[0-9]+")) quantity = second;
            else recipient = args[1];
        }
        MillFoodDef def;
        if ("random".equals(foodArg)) {
            def = millFoods.get(ThreadLocalRandom.current().nextInt(millFoods.size()));
        } else {
            def = millFoodsById.get(foodArg);
        }
        if (def == null) {
            sender.sendMessage("§c未知千年美食 ID: " + foodArg);
            return true;
        }
        Player target = findOnlinePlayerStrict(recipient);
        if (target == null) {
            sender.sendMessage("§c找不到在线玩家: " + recipient);
            return true;
        }
        int count = 1;
        if (quantity != null) {
            try {
                count = Math.max(1, Math.min(64, Integer.parseInt(quantity)));
            } catch (NumberFormatException ex) {
                sender.sendMessage("§c数量必须是 1~64 的整数。");
                return true;
            }
        }
        List<ItemStack> stacks = new ArrayList<>();
        for (int i = 0; i < (def.maxUses > 1 ? count : 1); i++) {
            stacks.add(createMillFoodItem(def, def.maxUses > 1 ? 1 : count));
        }
        DeliveryOutcome result = deliverItemsWithFeedback(target, stacks);
        if (result.delivered() != count) {
            sender.sendMessage("§c千年美食发放失败: " + def.id + " (" + result.delivered() + "/" + count + ")");
            return true;
        }
        if (!target.equals(sender)) {
            target.sendActionBar("§6" + def.zhName + " ×" + count + " §a已送达"
                    + (result.dropped() > 0 ? "§e（背包已满，请拾取脚边的食物）" : "§a，已放入背包"));
        }
        sender.sendMessage("§6[千年美食] §a已发放 §e" + def.zhName + " §7x" + count + " §a给 " + target.getName() + "。");
        return true;
    }

    private static Player findOnlinePlayerStrict(String rawName) {
        if (rawName == null || rawName.isBlank()) {
            return null;
        }
        String trimmed = rawName.trim();
        Player exact = Bukkit.getPlayerExact(trimmed);
        if (exact != null && exact.isOnline()) {
            return exact;
        }
        for (Player p : Bukkit.getOnlinePlayers()) {
            if (p != null && p.isOnline() && p.getName().equalsIgnoreCase(trimmed)) {
                return p;
            }
        }
        return null;
    }

    private record DeliveryOutcome(int inInventory, int dropped, int failed) {
        int delivered() {
            return inInventory + dropped;
        }
    }

    private DeliveryOutcome deliverItemsWithFeedback(Player target, List<ItemStack> stacks) {
        if (target == null || !target.isOnline() || target.isDead()) {
            int total = 0;
            if (stacks != null) {
                for (ItemStack s : stacks) {
                    if (s != null) total += Math.max(1, s.getAmount());
                }
            }
            return new DeliveryOutcome(0, 0, Math.max(1, total));
        }
        int inInv = 0;
        int dropped = 0;
        int failed = 0;
        for (ItemStack stack : stacks) {
            if (stack == null || stack.getType() == Material.AIR || stack.getAmount() <= 0) {
                failed++;
                continue;
            }
            int expected = stack.getAmount();
            try {
                Map<Integer, ItemStack> leftover = target.getInventory().addItem(stack);
                int leftoverCount = 0;
                if (!leftover.isEmpty()) {
                    World world = target.getWorld();
                    Location loc = target.getLocation();
                    for (ItemStack rem : leftover.values()) {
                        if (rem == null || rem.getType() == Material.AIR || rem.getAmount() <= 0) {
                            continue;
                        }
                        int remAmt = rem.getAmount();
                        leftoverCount += remAmt;
                        if (world != null && loc != null) {
                            Item droppedEntity = world.dropItemNaturally(loc, rem);
                            if (droppedEntity != null) {
                                dropped += remAmt;
                            } else {
                                failed += remAmt;
                            }
                        } else {
                            failed += remAmt;
                        }
                    }
                }
                inInv += Math.max(0, expected - leftoverCount);
            } catch (Exception ex) {
                failed += expected;
            }
        }
        return new DeliveryOutcome(inInv, dropped, failed);
    }

    private boolean handleMillGearCommand(CommandSender sender, String[] args) {
        if (!hasPrivilegedSenderAccess(sender, "geminicat.millgear.use")) {
            sender.sendMessage("§6[MillGear] §cFAILED: no_permission | 你没有权限使用 /millgear。");
            return true;
        }
        if (args.length < 2) {
            sender.sendMessage("§6[MillGear] §cFAILED: invalid_usage | 用法: /millgear <player> <gearId|zhName|armorSet|culture:id|random> [count]");
            return true;
        }
        Player target = findOnlinePlayerStrict(args[0]);
        if (target == null || !target.isOnline() || target.isDead()) {
            sender.sendMessage("§6[MillGear] §cFAILED: target_offline | 找不到在线玩家: " + args[0]);
            return true;
        }
        if (millGear.isEmpty()) {
            sender.sendMessage("§6[MillGear] §cFAILED: registry_empty | 千年装备目录未加载。");
            return true;
        }
        String rawGearArg = args[1].trim();
        String gearArg = rawGearArg.toLowerCase(Locale.ROOT);
        int count = 1;
        if (args.length >= 3) {
            try {
                int parsed = Integer.parseInt(args[2].trim());
                if (parsed < 1 || parsed > 16) {
                    sender.sendMessage("§6[MillGear] §cFAILED: invalid_count | 数量必须是 1~16 的整数。");
                    return true;
                }
                count = parsed;
            } catch (NumberFormatException ex) {
                sender.sendMessage("§6[MillGear] §cFAILED: invalid_count | 数量必须是 1~16 的整数。");
                return true;
            }
        }

        List<MillGearDef> matched = new ArrayList<>();
        String label;

        if ("random".equals(gearArg)) {
            MillGearDef picked = millGear.get(ThreadLocalRandom.current().nextInt(millGear.size()));
            matched.add(picked);
            label = picked.zhName;
        } else {
            // 1. 精确匹配单件装备 ID
            MillGearDef exactById = millGearById.get(gearArg);
            if (exactById != null) {
                matched.add(exactById);
                label = exactById.zhName;
            } else {
                // 2. 精确匹配中文名
                List<MillGearDef> exactByZh = new ArrayList<>();
                for (MillGearDef g : millGear) {
                    if (g.zhName != null && g.zhName.equalsIgnoreCase(rawGearArg)) {
                        exactByZh.add(g);
                    }
                }
                if (exactByZh.size() == 1) {
                    matched.add(exactByZh.get(0));
                    label = exactByZh.get(0).zhName;
                } else if (exactByZh.size() > 1) {
                    String preview = exactByZh.stream().limit(5).map(g -> g.id + "(" + g.zhName + ")").reduce((a, b) -> a + ", " + b).orElse("");
                    sender.sendMessage("§6[MillGear] §cFAILED: ambiguous_gear | 装备名称不明确「" + rawGearArg + "」，匹配到 "
                            + exactByZh.size() + " 项 (" + preview + ")，请指定精确 ID。");
                    return true;
                } else {
                    // 同名时裸 ID 指盔甲四件套，文明合集显式使用 culture:<id>。
                    boolean collection = gearArg.startsWith("culture:");
                    String cultureId = collection ? gearArg.substring("culture:".length()) : gearArg;
                    if (!collection) {
                        for (MillGearDef g : millGear) {
                            if (gearArg.equalsIgnoreCase(g.equipmentAsset)) matched.add(g);
                        }
                    }
                    if (!matched.isEmpty()) {
                        Set<String> slots = new HashSet<>();
                        for (MillGearDef g : matched) slots.add(g.slot);
                        if (matched.size() != 4 || !slots.equals(Set.of("HEAD", "CHEST", "LEGS", "FEET"))) {
                            sender.sendMessage("§6[MillGear] §cFAILED: invalid_armor_set | 套装部位不完整。");
                            return true;
                        }
                    } else if (!cultureId.isBlank()) {
                        for (MillGearDef g : millGear) {
                            if (cultureId.equalsIgnoreCase(g.culture)) matched.add(g);
                        }
                    }
                    if (!matched.isEmpty()) {
                        label = gearArg + " 系列 (" + matched.size() + " 件)";
                    } else {
                        // 4. 唯一子串匹配（若命中多项则明确拒绝为 ambiguous_gear，绝不随机发放）
                        List<MillGearDef> partial = new ArrayList<>();
                        for (MillGearDef g : millGear) {
                            boolean idHit = g.id != null && g.id.toLowerCase(Locale.ROOT).contains(gearArg);
                            boolean zhHit = g.zhName != null && g.zhName.toLowerCase(Locale.ROOT).contains(gearArg);
                            if (idHit || zhHit) {
                                partial.add(g);
                            }
                        }
                        if (partial.size() == 1) {
                            matched.add(partial.get(0));
                            label = partial.get(0).zhName;
                        } else if (partial.size() > 1) {
                            String preview = partial.stream().limit(5).map(g -> g.id + "(" + g.zhName + ")").reduce((a, b) -> a + ", " + b).orElse("");
                            sender.sendMessage("§6[MillGear] §cFAILED: ambiguous_gear | 装备查询「" + rawGearArg + "」不明确，匹配到 "
                                    + partial.size() + " 项 (" + preview + ")，请指定精确 ID。");
                            return true;
                        } else {
                            sender.sendMessage("§6[MillGear] §cFAILED: unknown_gear | 未知千年装备/文明/套装: " + rawGearArg);
                            return true;
                        }
                    }
                }
            }
        }

        List<ItemStack> toDeliver = new ArrayList<>();
        for (MillGearDef g : matched) {
            for (int i = 0; i < count; i++) {
                toDeliver.add(createMillGearItem(g, 1));
            }
        }
        DeliveryOutcome outcome = deliverItemsWithFeedback(target, toDeliver);
        int totalExpected = matched.size() * count;
        if (outcome.delivered() <= 0 || outcome.failed() >= totalExpected) {
            sender.sendMessage("§6[MillGear] §cFAILED: delivery_failed | 无法向 " + target.getName() + " 交付装备 " + label + "。");
            return true;
        }
        if (outcome.failed() > 0) {
            sender.sendMessage("§6[MillGear] §cFAILED: partial_delivery | 向 " + target.getName() + " 交付 " + label
                    + " 未完全成功 (背包 " + outcome.inInventory() + "，掉落 " + outcome.dropped() + "，失败 " + outcome.failed() + ")。");
            return true;
        }
        if (outcome.dropped() > 0) {
            sender.sendMessage("§6[MillGear] §eOK_DROPPED: §e" + label + " §7x" + count + " §e-> §f" + target.getName()
                    + " §7(背包已满，放入背包 " + outcome.inInventory() + " 件，掉落于脚下 " + outcome.dropped() + " 件)");
            return true;
        }
        sender.sendMessage("§6[MillGear] §aOK: §e" + label + " §7x" + count + " §a-> §f" + target.getName() + " §7(已放入背包)");
        return true;
    }

    private void giveMillBlockSamplePack(Player player, int count) {
        int given = 0;
        for (String id : SAMPLE_PACK_IDS) {
            MillBlockDef def = millBlocksById.get(id);
            if (def != null) {
                giveItemOrDrop(player, createMillBlockItem(def, count));
                given++;
            }
        }
        player.playSound(player.getLocation(), Sound.ENTITY_ITEM_PICKUP, 0.8f, 1.15f);
        player.sendMessage("§6[千年建材] §a已领取 §e" + given + " 种千年村庄古建方块样品包 §7(各 x" + count + ")§a，直接放置即可呈现原生材质！");
    }

    private ItemStack createMillBlockItem(MillBlockDef def, int count) {
        ItemStack stack = new ItemStack(Material.NOTE_BLOCK, count);
        ItemMeta meta = stack.getItemMeta();
        if (meta != null) {
            meta.setItemModel(NamespacedKey.fromString("millenaire:" + def.id));
            meta.setDisplayName("§e🧱 千年建材 · " + def.zhName);
            meta.setLore(List.of(
                    "§7千年村庄原生建筑方块",
                    "§8文化: " + def.culture + " | ID: " + def.id
            ));
            meta.getPersistentDataContainer().set(
                    millBlockSpecKey,
                    PersistentDataType.STRING,
                    def.instrument.name() + "," + def.note
            );
            stack.setItemMeta(meta);
        }
        return stack;
    }

    private static List<String> buildMillFoodLore(MillFoodDef def, int remainingUses) {
        List<String> lore = new ArrayList<>();
        lore.add("§7文化: §e" + def.culture);
        lore.add("§7" + def.description);
        if (def.maxUses > 1) {
            lore.add("§e剩余份数: §f" + remainingUses + " / " + def.maxUses);
        }
        if (def.alcoholic) {
            lore.add("§d🍺 含酒精饮品 · 饮用后微醺眩晕");
        }
        return lore;
    }

    private ItemStack createMillFoodItem(MillFoodDef def, int count) {
        int actualCount = def.maxUses > 1 ? 1 : Math.max(1, count);
        ItemStack stack = new ItemStack(Material.COOKED_BEEF, actualCount);
        ItemMeta meta = stack.getItemMeta();
        if (meta != null) {
            meta.setItemModel(NamespacedKey.fromString("millenaire:" + def.id));
            String prefix = "drink".equalsIgnoreCase(def.kind) ? "§b🍶 千年饮品 · " : "§6🍲 千年美食 · ";
            meta.setDisplayName(prefix + def.zhName);
            meta.setLore(buildMillFoodLore(def, def.maxUses));
            meta.getPersistentDataContainer().set(millFoodKey, PersistentDataType.STRING, def.id);
            if (def.maxUses > 1) {
                meta.setMaxStackSize(1);
                meta.getPersistentDataContainer().set(millFoodUsesKey, PersistentDataType.INTEGER, def.maxUses);
            }
            FoodComponent food = meta.getFood();
            food.setNutrition(def.nutrition);
            food.setSaturation(def.saturation);
            food.setCanAlwaysEat(true);
            meta.setFood(food);
            stack.setItemMeta(meta);
        }
        return stack;
    }

    private ItemStack createMillGearItem(MillGearDef def, int count) {
        ItemStack stack = new ItemStack(def.material, Math.max(1, count));
        ItemMeta meta = stack.getItemMeta();
        if (meta != null) {
            meta.setItemModel(NamespacedKey.fromString("millenaire:" + def.id));
            String icon = switch (def.category) {
                case "weapon" -> "§b⚔ ";
                case "armor" -> "§b🛡 ";
                default -> "§b⚒ ";
            };
            meta.setDisplayName(icon + def.zhName);
            meta.setLore(List.of(
                    "§7文化: §e" + def.culture,
                    "§7" + def.description,
                    "§8千年村庄原生装备"
            ));
            meta.getPersistentDataContainer().set(millGearKey, PersistentDataType.STRING, def.id);
            if (def.equipmentAsset != null && !def.equipmentAsset.isEmpty()) {
                EquippableComponent eq = meta.getEquippable();
                EquipmentSlot eqSlot = resolveEquipmentSlot(def.slot);
                if (eqSlot != null) {
                    eq.setSlot(eqSlot);
                }
                eq.setModel(NamespacedKey.fromString("millenaire:" + def.equipmentAsset));
                meta.setEquippable(eq);
            }
            for (GearEnchantDef ench : def.enchants) {
                Enchantment eType = resolveEnchantment(ench.type);
                if (eType != null) {
                    meta.addEnchant(eType, ench.level, true);
                }
            }
            stack.setItemMeta(meta);
        }
        return stack;
    }

    private static EquipmentSlot resolveEquipmentSlot(String rawSlot) {
        if (rawSlot == null || rawSlot.isBlank()) {
            return null;
        }
        return switch (rawSlot.trim().toUpperCase(Locale.ROOT)) {
            case "HEAD" -> EquipmentSlot.HEAD;
            case "CHEST" -> EquipmentSlot.CHEST;
            case "LEGS" -> EquipmentSlot.LEGS;
            case "FEET" -> EquipmentSlot.FEET;
            default -> null;
        };
    }

    private static Enchantment resolveEnchantment(String rawType) {
        if (rawType == null || rawType.isBlank()) {
            return null;
        }
        NamespacedKey key = NamespacedKey.fromString(rawType.trim().toLowerCase(Locale.ROOT));
        return key != null ? Registry.ENCHANTMENT.get(key) : null;
    }

    private void giveItemOrDrop(Player player, ItemStack stack) {
        Map<Integer, ItemStack> leftover = player.getInventory().addItem(stack);
        if (!leftover.isEmpty()) {
            for (ItemStack rem : leftover.values()) {
                player.getWorld().dropItemNaturally(player.getLocation(), rem);
            }
        }
    }

    @SuppressWarnings("deprecation")
    private static PotionEffectType resolvePotionEffectType(String rawType) {
        if (rawType == null || rawType.isBlank()) {
            return null;
        }
        NamespacedKey key = NamespacedKey.fromString(rawType.trim().toLowerCase(Locale.ROOT));
        if (key != null) {
            PotionEffectType found = Registry.EFFECT.get(key);
            if (found != null) {
                return found;
            }
        }
        return PotionEffectType.getByName(rawType.trim().toUpperCase(Locale.ROOT));
    }

    private void loadMillenaireBlocks() {
        millBlocksById.clear();
        millBlocksByStateKey.clear();
        millBlocks.clear();
        try (InputStream is = getResource("millenaire_blocks_registry.json")) {
            if (is == null) {
                getLogger().warning("Bundled resource millenaire_blocks_registry.json not found.");
                return;
            }
            JsonElement root = JsonParser.parseReader(new InputStreamReader(is, StandardCharsets.UTF_8));
            if (!root.isJsonArray()) {
                return;
            }
            for (JsonElement el : root.getAsJsonArray()) {
                if (!el.isJsonObject()) {
                    continue;
                }
                try {
                    JsonObject obj = el.getAsJsonObject();
                    String id = hasNonNull(obj, "id") ? obj.get("id").getAsString().trim().toLowerCase(Locale.ROOT) : "";
                    String zhName = hasNonNull(obj, "zhName") ? obj.get("zhName").getAsString().trim() : id;
                    String culture = hasNonNull(obj, "culture") ? obj.get("culture").getAsString().trim() : "norman";
                    String instStr = hasNonNull(obj, "instrument") ? obj.get("instrument").getAsString().trim().toUpperCase(Locale.ROOT) : "BANJO";
                    int note = hasNonNull(obj, "note") ? Math.max(0, Math.min(24, Integer.parseInt(obj.get("note").getAsString().trim()))) : 1;
                    if (id.isEmpty()) {
                        continue;
                    }
                    Instrument instrument = Instrument.valueOf(instStr);
                    MillBlockDef def = new MillBlockDef(id, zhName, culture, instrument, note);
                    millBlocksById.put(id, def);
                    millBlocksByStateKey.put(instrument.name() + ":" + note, def);
                    millBlocks.add(def);
                } catch (Exception entryEx) {
                    getLogger().warning("Skipping malformed millenaire block entry: " + entryEx.getMessage());
                }
            }
        } catch (Exception ex) {
            getLogger().warning("Failed to load millenaire_blocks_registry.json: " + ex.getMessage());
        }
    }

    private void loadMillenaireFoods() {
        millFoodsById.clear();
        millFoods.clear();
        try (InputStream is = getResource("millenaire_foods_registry.json")) {
            if (is == null) {
                getLogger().warning("Bundled resource millenaire_foods_registry.json not found.");
                return;
            }
            JsonElement root = JsonParser.parseReader(new InputStreamReader(is, StandardCharsets.UTF_8));
            if (!root.isJsonArray()) {
                return;
            }
            for (JsonElement el : root.getAsJsonArray()) {
                if (!el.isJsonObject()) {
                    continue;
                }
                try {
                    JsonObject obj = el.getAsJsonObject();
                    String id = hasNonNull(obj, "id") ? obj.get("id").getAsString().trim().toLowerCase(Locale.ROOT) : "";
                    if (id.isEmpty()) {
                        continue;
                    }
                    String zhName = hasNonNull(obj, "zhName") ? obj.get("zhName").getAsString().trim() : id;
                    String culture = hasNonNull(obj, "culture") ? obj.get("culture").getAsString().trim() : "norman";
                    String kind = hasNonNull(obj, "kind") ? obj.get("kind").getAsString().trim() : "food";
                    int nutrition = hasNonNull(obj, "nutrition") ? obj.get("nutrition").getAsInt() : 6;
                    float saturation = hasNonNull(obj, "saturation") ? obj.get("saturation").getAsFloat() : 8.0f;
                    int maxUses = hasNonNull(obj, "maxUses") ? Math.max(1, obj.get("maxUses").getAsInt()) : 1;
                    boolean alcoholic = hasNonNull(obj, "alcoholic") && obj.get("alcoholic").getAsBoolean();
                    String description = hasNonNull(obj, "description") ? obj.get("description").getAsString().trim() : "";
                    List<FoodEffectDef> effects = new ArrayList<>();
                    if (hasNonNull(obj, "effects") && obj.get("effects").isJsonArray()) {
                        for (JsonElement effEl : obj.getAsJsonArray("effects")) {
                            if (!effEl.isJsonObject()) {
                                continue;
                            }
                            JsonObject effObj = effEl.getAsJsonObject();
                            String type = hasNonNull(effObj, "type") ? effObj.get("type").getAsString().trim() : "";
                            int durationTicks = hasNonNull(effObj, "durationTicks") ? effObj.get("durationTicks").getAsInt() : 200;
                            int amplifier = hasNonNull(effObj, "amplifier") ? effObj.get("amplifier").getAsInt() : 0;
                            if (!type.isEmpty()) {
                                effects.add(new FoodEffectDef(type, durationTicks, amplifier));
                            }
                        }
                    }
                    MillFoodDef def = new MillFoodDef(id, zhName, culture, kind, nutrition, saturation, maxUses, alcoholic, List.copyOf(effects), description);
                    millFoodsById.put(id, def);
                    millFoods.add(def);
                } catch (Exception entryEx) {
                    getLogger().warning("Skipping malformed millenaire food entry: " + entryEx.getMessage());
                }
            }
        } catch (Exception ex) {
            getLogger().warning("Failed to load millenaire_foods_registry.json: " + ex.getMessage());
        }
    }

    private void loadMillenaireGear() {
        millGearById.clear();
        millGear.clear();
        try (InputStream is = getResource("millenaire_gear_registry.json")) {
            if (is == null) {
                getLogger().warning("Bundled resource millenaire_gear_registry.json not found.");
                return;
            }
            JsonElement root = JsonParser.parseReader(new InputStreamReader(is, StandardCharsets.UTF_8));
            if (!root.isJsonObject()) {
                return;
            }
            JsonObject rootObj = root.getAsJsonObject();
            if (!hasNonNull(rootObj, "items") || !rootObj.get("items").isJsonArray()) {
                return;
            }
            for (JsonElement el : rootObj.getAsJsonArray("items")) {
                if (!el.isJsonObject()) {
                    continue;
                }
                try {
                    JsonObject obj = el.getAsJsonObject();
                    String id = hasNonNull(obj, "id") ? obj.get("id").getAsString().trim().toLowerCase(Locale.ROOT) : "";
                    if (id.isEmpty()) {
                        continue;
                    }
                    String zhName = hasNonNull(obj, "zhName") ? obj.get("zhName").getAsString().trim() : id;
                    String culture = hasNonNull(obj, "culture") ? obj.get("culture").getAsString().trim() : "norman";
                    String category = hasNonNull(obj, "category") ? obj.get("category").getAsString().trim() : "tool";
                    String slot = hasNonNull(obj, "slot") ? obj.get("slot").getAsString().trim() : "";
                    String matName = hasNonNull(obj, "material") ? obj.get("material").getAsString().trim().toUpperCase(Locale.ROOT) : "IRON_SWORD";
                    Material material = Material.matchMaterial(matName);
                    if (material == null) {
                        material = Material.IRON_SWORD;
                    }
                    String equipmentAsset = hasNonNull(obj, "equipmentAsset") ? obj.get("equipmentAsset").getAsString().trim() : "";
                    String description = hasNonNull(obj, "description") ? obj.get("description").getAsString().trim() : "";
                    List<GearEnchantDef> enchants = new ArrayList<>();
                    if (hasNonNull(obj, "enchants") && obj.get("enchants").isJsonArray()) {
                        for (JsonElement enchEl : obj.getAsJsonArray("enchants")) {
                            if (!enchEl.isJsonObject()) {
                                continue;
                            }
                            JsonObject enchObj = enchEl.getAsJsonObject();
                            String type = hasNonNull(enchObj, "type") ? enchObj.get("type").getAsString().trim() : "";
                            int level = hasNonNull(enchObj, "level") ? Math.max(1, enchObj.get("level").getAsInt()) : 1;
                            if (!type.isEmpty()) {
                                enchants.add(new GearEnchantDef(type, level));
                            }
                        }
                    }
                    MillGearDef def = new MillGearDef(
                            id, zhName, culture, category, slot, material, equipmentAsset, List.copyOf(enchants), description
                    );
                    millGearById.put(id, def);
                    millGear.add(def);
                } catch (Exception entryEx) {
                    getLogger().warning("Skipping malformed millenaire gear entry: " + entryEx.getMessage());
                }
            }
        } catch (Exception ex) {
            getLogger().warning("Failed to load millenaire_gear_registry.json: " + ex.getMessage());
        }
    }

    private boolean isNotreDameWand(ItemStack item) {
        if (item == null || item.getType() == Material.AIR || !item.hasItemMeta()) {
            return false;
        }
        ItemMeta meta = item.getItemMeta();
        if (meta == null) {
            return false;
        }
        Byte flag = meta.getPersistentDataContainer().get(marvelWandKey, PersistentDataType.BYTE);
        return flag != null && flag == (byte) 1;
    }

    private String getNotreDameWandToken(ItemStack item) {
        if (item == null || !item.hasItemMeta()) {
            return "";
        }
        ItemMeta meta = item.getItemMeta();
        if (meta == null) {
            return "";
        }
        String token = meta.getPersistentDataContainer().get(marvelTokenKey, PersistentDataType.STRING);
        return token != null ? token : "";
    }

    private ItemStack createNotreDameMarvelWand(String token) {
        ItemStack stack = new ItemStack(Material.END_ROD);
        ItemMeta meta = stack.getItemMeta();
        if (meta != null) {
            meta.setDisplayName(MARVEL_WAND_DISPLAY_NAME);
            meta.addEnchant(Enchantment.UNBREAKING, 1, true);
            meta.addItemFlags(ItemFlag.HIDE_ENCHANTS);
            meta.setLore(List.of(
                    "§6屠龙里程碑唯一信物 · 诺曼终极奇观",
                    "§7建筑尺寸: §f48 × 53 × 112 (双钟楼正门朝向玩家)",
                    "§a• 右键开阔平地: §f预览圣母院轮廓 (10秒)",
                    "§e• 12秒内再右键确认: §f立即开工建造",
                    "§c⚠ 受理后消耗，取消施工时退还"
            ));
            PersistentDataContainer pdc = meta.getPersistentDataContainer();
            pdc.set(marvelWandKey, PersistentDataType.BYTE, (byte) 1);
            pdc.set(marvelTokenKey, PersistentDataType.STRING, token);
            stack.setItemMeta(meta);
        }
        return stack;
    }

    private Player resolveMilestoneRecipient(Player triggerPlayer, Location loc) {
        if (triggerPlayer != null && triggerPlayer.isOnline() && !isGeminiCatBot(triggerPlayer)) {
            return triggerPlayer;
        }
        if (loc != null && loc.getWorld() != null) {
            Player nearest = null;
            double bestDistSq = Double.MAX_VALUE;
            for (Player p : loc.getWorld().getPlayers()) {
                if (!p.isOnline() || isGeminiCatBot(p)) {
                    continue;
                }
                double dSq = p.getLocation().distanceSquared(loc);
                if (dSq < bestDistSq) {
                    bestDistSq = dSq;
                    nearest = p;
                }
            }
            if (nearest != null) {
                return nearest;
            }
        }
        for (Player p : Bukkit.getOnlinePlayers()) {
            if (p.isOnline() && !isGeminiCatBot(p)) {
                return p;
            }
        }
        return null;
    }

    private void deliverMarvelRefund(Player player) {
        if (!refundPending || player == null || !player.isOnline() || !player.getName().equals(notreDameWandGrantedTo)) return;
        giveItemOrDrop(player, createNotreDameMarvelWand(notreDameWandToken));
        refundPending = false;
        saveMilestones(true);
        player.sendMessage("§d奇观施工已取消，已退还专属权杖。");
    }

    private synchronized void tryUnlockNotreDameMilestone(Player triggerPlayer, Location loc, String source) {
        if (notreDameWandGranted || notreDameWandConsumed) {
            return;
        }
        Player recipient = resolveMilestoneRecipient(triggerPlayer, loc);
        if (recipient == null) {
            dragonSlain = true;
            if (dragonSlainAt == null || dragonSlainAt.isBlank()) {
                dragonSlainAt = Instant.now().toString();
            }
            notreDamePendingGrant = true;
            saveMilestones();
            getLogger().info("[MillMarvel] Ender Dragon milestone triggered (" + source + ") with no non-Bot player online; marked pending grant.");
            return;
        }

        String nowIso = Instant.now().toString();
        String token = UUID.randomUUID().toString();
        dragonSlain = true;
        if (dragonSlainAt == null || dragonSlainAt.isBlank()) {
            dragonSlainAt = nowIso;
        }
        if (dragonSlainBy == null || dragonSlainBy.isBlank()) {
            dragonSlainBy = recipient.getName();
        }
        notreDameWandGranted = true;
        notreDameWandGrantedTo = recipient.getName();
        notreDameWandToken = token;
        notreDamePendingGrant = false;
        saveMilestones();

        ItemStack wand = createNotreDameMarvelWand(token);
        giveItemOrDrop(recipient, wand);

        String chatMsg = "§6✦ [屠龙里程碑解锁] §f勇者 §b" + recipient.getName()
                + " §f获赐本世界唯一一张 §d「诺曼奇观·巴黎圣母院专属权杖」§f！(单次使用，用完即消散)";
        for (Player online : Bukkit.getOnlinePlayers()) {
            online.sendMessage(chatMsg);
            online.sendTitle("§6✦ 屠龙奇观解锁 ✦", "§d" + recipient.getName() + " 获赐「巴黎圣母院」唯一权杖", 10, 80, 20);
            online.playSound(online.getLocation(), Sound.UI_TOAST_CHALLENGE_COMPLETE, 1.0f, 1.0f);
        }
        getLogger().info("[MillMarvel] Granted unique Notre Dame Marvel Wand to " + recipient.getName() + " via " + source);
    }

    private void handleNotreDameWandInteract(PlayerInteractEvent event, ItemStack item) {
        Action action = event.getAction();
        if (action != Action.RIGHT_CLICK_AIR && action != Action.RIGHT_CLICK_BLOCK) {
            return;
        }
        event.setCancelled(true);
        Player player = event.getPlayer();

        String itemToken = getNotreDameWandToken(item);
        boolean tokenMismatch = !notreDameWandGranted || notreDameWandToken.isBlank() || !notreDameWandToken.equals(itemToken);
        if (notreDameWandConsumed || tokenMismatch) {
            player.getInventory().setItemInMainHand(null);
            player.playSound(player.getLocation(), Sound.ENTITY_ITEM_BREAK, 0.9f, 0.9f);
            player.sendMessage("§c[奇观权杖] 巴黎圣母院专属权杖已消耗或失效，本世界无法再次使用或获得。");
            return;
        }

        if (player.isSneaking() || action == Action.RIGHT_CLICK_AIR || event.getClickedBlock() == null) {
            player.sendMessage("§d[奇观权杖] §f请面向开阔平地§a右键地面§f预览「诺曼奇观·巴黎圣母院」(48×53×112，双钟楼正门面向你)，§e12秒内再右键同一位置§f即可奠基开工（单次使用后即刻消散）。");
            return;
        }

        if (notreDameConfirmPending) {
            player.sendMessage("§e[奇观权杖] 正在通知猫猫启动巴黎圣母院施工，请稍候...");
            return;
        }

        Block clicked = event.getClickedBlock();
        Location anchor = resolveGroundAnchor(clicked);
        String lookDir = yawToCardinal(player.getLocation().getYaw());
        String doorFacing = oppositeCardinal(lookDir);

        PreviewState existing = activePreviews.get(player.getUniqueId());
        long now = System.currentTimeMillis();
        if (existing != null
                && NOTRE_DAME_ID.equals(existing.blueprintId())
                && (now - existing.timestampMs()) <= CONFIRM_WINDOW_MS
                && existing.anchor().getWorld() != null
                && existing.anchor().getWorld().equals(anchor.getWorld())
                && existing.anchor().equals(anchor)) {
            notreDameConfirmPending = true;
            clearPreview(player.getUniqueId());
            player.sendActionBar("§d✦ 正在激活巴黎圣母院奇观权杖，通知猫猫开工...");
            sendConstruction(player, existing, NOTRE_DAME_SUMMARY, null, false);
            return;
        }

        startMarvelPreview(player, anchor, lookDir, doorFacing);
    }

    private Location resolveGroundAnchor(Block clicked) {
        Block base = clicked;
        int minY = base.getWorld().getMinHeight();
        while (base.isReplaceable() && base.getY() > minY) {
            base = base.getRelative(0, -1, 0);
        }
        return new Location(base.getWorld(), base.getX(), base.getY() + 1.0, base.getZ());
    }

    private void startMarvelPreview(Player player, Location anchor, String lookDir, String doorFacing) {
        clearPreview(player.getUniqueId());

        int[] box = computeBoundingBox(anchor, NOTRE_DAME_SUMMARY, lookDir, doorFacing);
        int surfaceY = anchor.getBlockY();
        Location entrance = computeEntrance(anchor, lookDir);
        List<BlockDisplay> holograms = new ArrayList<>();

        BukkitRunnable runnable = new BukkitRunnable() {
            int ticks = 0;

            @Override
            public void run() {
                if (!player.isOnline() || ticks >= PREVIEW_MAX_TICKS) {
                    clearPreview(player.getUniqueId());
                    cancel();
                    return;
                }
                renderMarvelBoundingParticles(player, box[0], box[1], box[2], box[3], box[4], box[5], surfaceY, entrance);
                ticks += 10;
            }
        };
        runnable.runTaskTimer(this, 0L, 10L);

        PreviewState state = new PreviewState(NOTRE_DAME_ID, null, null, anchor, lookDir, doorFacing, System.currentTimeMillis(), UUID.randomUUID(), runnable, holograms);
        activePreviews.put(player.getUniqueId(), state);
        sendConstruction(player, state, NOTRE_DAME_SUMMARY, null, true);
        String query = "blueprintId=" + URLEncoder.encode(NOTRE_DAME_ID, StandardCharsets.UTF_8)
                + "&facing=" + URLEncoder.encode(doorFacing, StandardCharsets.UTF_8)
                + "&level=0&maxBlocks=" + MAX_MARVEL_HOLOGRAM_BLOCKS;
        fetchAndSpawnHologram(player, state, anchor.getWorld(), box[0], box[2], box[4], query, MARVEL_HOLOGRAM_GLOW);

        player.playSound(player.getLocation(), Sound.BLOCK_BELL_USE, 0.9f, 1.15f);
        player.sendActionBar("§d✦ 全息预览 [诺曼奇观·巴黎圣母院] (48x53x112, 正门朝向 " + doorFacing + ") — 12秒内再次右键确认，受理后消耗权杖");
        player.sendMessage("§d[奇观权杖] §e已开启全息预览「诺曼奇观·巴黎圣母院」§7(锚点 " + box[0] + "," + box[2] + "," + box[4]
                + ", 占用 X:" + box[0] + "~" + box[1] + " Y:" + box[2] + "~" + box[3] + " Z:" + box[4] + "~" + box[5]
                + ", 双钟楼正门朝向 " + doorFacing + ")。§c⚠ 12秒内再次右键地面确认开工，受理后消耗权杖！");
    }

    private void renderMarvelBoundingParticles(Player player, int minX, int maxX, int minY, int maxY, int minZ, int maxZ, int surfaceY, Location entrance) {
        World world = player.getWorld();
        double yGround = surfaceY + 0.2;
        double yTop = maxY + 0.2;

        // Sample every 2 blocks on the 48x112 ground perimeter so particles stay crisp without lag
        for (int x = minX; x <= maxX; x += 2) {
            player.spawnParticle(Particle.END_ROD, new Location(world, x + 0.5, yGround, minZ + 0.5), 1, 0, 0, 0, 0);
            player.spawnParticle(Particle.END_ROD, new Location(world, x + 0.5, yGround, maxZ + 0.5), 1, 0, 0, 0, 0);
        }
        player.spawnParticle(Particle.END_ROD, new Location(world, maxX + 0.5, yGround, minZ + 0.5), 1, 0, 0, 0, 0);
        player.spawnParticle(Particle.END_ROD, new Location(world, maxX + 0.5, yGround, maxZ + 0.5), 1, 0, 0, 0, 0);

        for (int z = minZ; z <= maxZ; z += 2) {
            player.spawnParticle(Particle.END_ROD, new Location(world, minX + 0.5, yGround, z + 0.5), 1, 0, 0, 0, 0);
            player.spawnParticle(Particle.END_ROD, new Location(world, maxX + 0.5, yGround, z + 0.5), 1, 0, 0, 0, 0);
        }

        // 4 vertical corner pillars sampled every 2 blocks
        int[][] corners = {{minX, minZ}, {maxX, minZ}, {minX, maxZ}, {maxX, maxZ}};
        for (int[] c : corners) {
            for (int y = minY; y <= maxY; y += 2) {
                player.spawnParticle(Particle.END_ROD, new Location(world, c[0] + 0.5, y + 0.2, c[1] + 0.5), 1, 0, 0, 0, 0);
            }
            player.spawnParticle(Particle.END_ROD, new Location(world, c[0] + 0.5, yTop, c[1] + 0.5), 1, 0, 0, 0, 0);
        }

        // Front portal entrance highlight
        Location portalCenter = entrance.clone().add(0.5, 1.2, 0.5);
        player.spawnParticle(Particle.TOTEM_OF_UNDYING, portalCenter, 6, 0.4, 0.5, 0.4, 0.02);
        player.spawnParticle(Particle.HAPPY_VILLAGER, portalCenter, 4, 0.35, 0.4, 0.35, 0.01);
    }

    private void removeAllNotreDameWands(Player player) {
        Inventory inv = player.getInventory();
        for (int i = 0; i < inv.getSize(); i++) {
            if (isNotreDameWand(inv.getItem(i))) {
                inv.setItem(i, null);
            }
        }
        if (isNotreDameWand(player.getInventory().getItemInMainHand())) {
            player.getInventory().setItemInMainHand(null);
        }
        if (isNotreDameWand(player.getInventory().getItemInOffHand())) {
            player.getInventory().setItemInOffHand(null);
        }
    }

    private boolean handleMillMarvelCommand(CommandSender sender, String[] args) {
        if (!sender.hasPermission("geminicat.millmarvel.use") && !(sender instanceof ConsoleCommandSender) && !sender.isOp()) {
            sender.sendMessage("§c你没有权限查看 /millmarvel 状态。");
            return true;
        }
        sender.sendMessage("§6✦ [末影龙奇观里程碑 · 诺曼巴黎圣母院] ✦");
        sender.sendMessage("§7 - 末影龙击杀解锁: " + (dragonSlain
                ? ("§a已解锁 §7(" + (dragonSlainBy.isBlank() ? "未知" : dragonSlainBy) + " @ " + dragonSlainAt + ")")
                : "§c尚未击杀末影龙"));
        sender.sendMessage("§7 - 唯一奇观权杖发放: " + (notreDameWandGranted
                ? ("§a已发放给 §b" + notreDameWandGrantedTo)
                : (notreDamePendingGrant ? "§e待上线自动补发" : "§7未发放")));
        sender.sendMessage("§7 - 权杖使用状态: " + (notreDameWandConsumed
                ? ("§d已消耗并奠基 §7(锚点: §f" + notreDameAnchor + " §7@ " + notreDameBuiltAt + ")")
                : (notreDameWandGranted ? "§a持有中（单次使用）" : "§7未获得")));
        return true;
    }

    private synchronized void loadMilestones() {
        if (milestonesFile == null || !milestonesFile.exists()) {
            saveMilestones();
            return;
        }
        try {
            String raw = Files.readString(milestonesFile.toPath(), StandardCharsets.UTF_8);
            JsonElement rootEl = JsonParser.parseString(raw);
            if (!rootEl.isJsonObject()) {
                return;
            }
            JsonObject obj = rootEl.getAsJsonObject();
            try {
                dragonSlain = hasNonNull(obj, "dragonSlain") && obj.get("dragonSlain").getAsBoolean();
            } catch (Exception fieldEx) {
                getLogger().warning("Skipping malformed milestones field 'dragonSlain': " + fieldEx.getMessage());
            }
            try {
                dragonSlainAt = hasNonNull(obj, "dragonSlainAt") ? obj.get("dragonSlainAt").getAsString() : "";
            } catch (Exception fieldEx) {
                getLogger().warning("Skipping malformed milestones field 'dragonSlainAt': " + fieldEx.getMessage());
            }
            try {
                dragonSlainBy = hasNonNull(obj, "dragonSlainBy") ? obj.get("dragonSlainBy").getAsString() : "";
            } catch (Exception fieldEx) {
                getLogger().warning("Skipping malformed milestones field 'dragonSlainBy': " + fieldEx.getMessage());
            }
            try {
                notreDameWandGranted = hasNonNull(obj, "notreDameWandGranted") && obj.get("notreDameWandGranted").getAsBoolean();
            } catch (Exception fieldEx) {
                getLogger().warning("Skipping malformed milestones field 'notreDameWandGranted': " + fieldEx.getMessage());
            }
            try {
                notreDameWandGrantedTo = hasNonNull(obj, "notreDameWandGrantedTo") ? obj.get("notreDameWandGrantedTo").getAsString() : "";
            } catch (Exception fieldEx) {
                getLogger().warning("Skipping malformed milestones field 'notreDameWandGrantedTo': " + fieldEx.getMessage());
            }
            try {
                notreDameWandToken = hasNonNull(obj, "notreDameWandToken") ? obj.get("notreDameWandToken").getAsString() : "";
            } catch (Exception fieldEx) {
                getLogger().warning("Skipping malformed milestones field 'notreDameWandToken': " + fieldEx.getMessage());
            }
            try {
                notreDameJobId = hasNonNull(obj, "notreDameJobId") ? obj.get("notreDameJobId").getAsString() : "";
                refundPending = hasNonNull(obj, "refundPending") && obj.get("refundPending").getAsBoolean();
                notreDameWandConsumed = hasNonNull(obj, "notreDameWandConsumed") && obj.get("notreDameWandConsumed").getAsBoolean();
            } catch (Exception fieldEx) {
                getLogger().warning("Skipping malformed milestones field 'notreDameWandConsumed': " + fieldEx.getMessage());
            }
            try {
                notreDameBuiltAt = hasNonNull(obj, "notreDameBuiltAt") ? obj.get("notreDameBuiltAt").getAsString() : "";
            } catch (Exception fieldEx) {
                getLogger().warning("Skipping malformed milestones field 'notreDameBuiltAt': " + fieldEx.getMessage());
            }
            try {
                notreDameAnchor = hasNonNull(obj, "notreDameAnchor") ? obj.get("notreDameAnchor").getAsString() : "";
            } catch (Exception fieldEx) {
                getLogger().warning("Skipping malformed milestones field 'notreDameAnchor': " + fieldEx.getMessage());
            }
            try {
                notreDamePendingGrant = hasNonNull(obj, "notreDamePendingGrant") && obj.get("notreDamePendingGrant").getAsBoolean();
            } catch (Exception fieldEx) {
                getLogger().warning("Skipping malformed milestones field 'notreDamePendingGrant': " + fieldEx.getMessage());
            }
        } catch (Exception ex) {
            getLogger().warning("Failed to load milestones.json: " + ex.getMessage());
        }
    }

    private void saveMilestones() {
        saveMilestones(false);
    }

    private void saveMilestones(boolean forceSync) {
        if (milestonesFile == null) {
            return;
        }
        JsonObject obj = new JsonObject();
        obj.addProperty("dragonSlain", dragonSlain);
        obj.addProperty("dragonSlainAt", dragonSlainAt != null ? dragonSlainAt : "");
        obj.addProperty("dragonSlainBy", dragonSlainBy != null ? dragonSlainBy : "");
        obj.addProperty("notreDameWandGranted", notreDameWandGranted);
        obj.addProperty("notreDameWandGrantedTo", notreDameWandGrantedTo != null ? notreDameWandGrantedTo : "");
        obj.addProperty("notreDameWandToken", notreDameWandToken != null ? notreDameWandToken : "");
        obj.addProperty("notreDameJobId", notreDameJobId);
        obj.addProperty("refundPending", refundPending);
        obj.addProperty("notreDameWandConsumed", notreDameWandConsumed);
        obj.addProperty("notreDameBuiltAt", notreDameBuiltAt != null ? notreDameBuiltAt : "");
        obj.addProperty("notreDameAnchor", notreDameAnchor != null ? notreDameAnchor : "");
        obj.addProperty("notreDamePendingGrant", notreDamePendingGrant);
        writeJsonFileAtomically(milestonesFile, gson.toJson(obj), "milestones.json", forceSync);
    }

    private boolean isBotInternalTaggedItem(ItemStack stack) {
        if (stack == null || stack.getType().isAir()) return true;
        ItemMeta meta = stack.getItemMeta();
        if (meta == null) return false;
        PersistentDataContainer pdc = meta.getPersistentDataContainer();
        for (NamespacedKey key : pdc.getKeys()) {
            String k = key.getKey();
            if ("geminicat_build".equals(k) || "geminicat_personal".equals(k)) {
                return true;
            }
        }
        return false;
    }

    private boolean isSharedStorageMaterial(Material mat) {
        return mat == Material.CHEST || mat == Material.TRAPPED_CHEST || mat == Material.BARREL;
    }

    private JsonObject inspectStorageContainerAt(World world, int x, int y, int z, Set<String> seenPairs) {
        if (!world.isChunkLoaded(x >> 4, z >> 4)) return null;
        Block block = world.getBlockAt(x, y, z);
        Material mat = block.getType();
        if (!isSharedStorageMaterial(mat)) {
            JsonObject miss = new JsonObject();
            miss.addProperty("x", x);
            miss.addProperty("y", y);
            miss.addProperty("z", z);
            miss.addProperty("m", true);
            return miss;
        }
        BlockState state = block.getState();
        if (!(state instanceof Container container)) return null;

        Inventory inv = container.getInventory();
        int px = x, py = y, pz = z;
        int sx = Integer.MIN_VALUE, sy = Integer.MIN_VALUE, sz = Integer.MIN_VALUE;
        boolean isDouble = false;
        if (inv instanceof DoubleChestInventory dci) {
            Location lLoc = dci.getLeftSide().getLocation();
            Location rLoc = dci.getRightSide().getLocation();
            if (lLoc != null && rLoc != null) {
                int lx = lLoc.getBlockX(), ly = lLoc.getBlockY(), lz = lLoc.getBlockZ();
                int rx = rLoc.getBlockX(), ry = rLoc.getBlockY(), rz = rLoc.getBlockZ();
                if (lx < rx || (lx == rx && (ly < ry || (ly == ry && lz <= rz)))) {
                    px = lx; py = ly; pz = lz;
                    sx = rx; sy = ry; sz = rz;
                } else {
                    px = rx; py = ry; pz = rz;
                    sx = lx; sy = ly; sz = lz;
                }
                isDouble = true;
            }
        }
        String dedupKey = isDouble ? (px + "," + py + "," + pz + "|" + sx + "," + sy + "," + sz) : (px + "," + py + "," + pz);
        if (!seenPairs.add(dedupKey)) return null;

        Map<String, Integer> counts = new LinkedHashMap<>();
        for (ItemStack item : inv.getContents()) {
            if (item == null || item.getType().isAir() || item.getAmount() <= 0) continue;
            if (isBotInternalTaggedItem(item)) continue;
            String itemKey = item.getType().getKey().getKey();
            counts.merge(itemKey, item.getAmount(), Integer::sum);
        }

        JsonObject entry = new JsonObject();
        entry.addProperty("x", px);
        entry.addProperty("y", py);
        entry.addProperty("z", pz);
        if (isDouble) {
            entry.addProperty("sx", sx);
            entry.addProperty("sy", sy);
            entry.addProperty("sz", sz);
            entry.addProperty("d", true);
        }
        entry.addProperty("k", mat.getKey().getKey());
        if (block.getBlockData() instanceof Directional dir) {
            entry.addProperty("f", dir.getFacing().name().toLowerCase(Locale.ROOT));
        }
        JsonObject itemsObj = new JsonObject();
        for (Map.Entry<String, Integer> e : counts.entrySet()) {
            itemsObj.addProperty(e.getKey(), e.getValue());
        }
        entry.add("i", itemsObj);
        return entry;
    }

    private boolean handleGeminiCatScanChestsCommand(CommandSender sender, String[] args) {
        if (!sender.isOp() && !(sender instanceof ConsoleCommandSender) && !sender.hasPermission("geminicat.player_state")) {
            return true;
        }
        if (args.length < 3) return false;
        String reqId = args[0].replaceAll("[^A-Za-z0-9_-]", "");
        if (reqId.isEmpty()) reqId = "0";
        String mode = args[1].toLowerCase(Locale.ROOT);

        World world = null;
        if (sender instanceof Player p) {
            world = p.getWorld();
        } else {
            Player botPlayer = Bukkit.getPlayerExact(botUsername);
            if (botPlayer != null) world = botPlayer.getWorld();
            else if (!Bukkit.getWorlds().isEmpty()) world = Bukkit.getWorlds().get(0);
        }
        if (world == null) {
            sender.sendMessage("[GC_CHEST_SCAN]" + reqId + ":1/1:{\"c\":[]}");
            return true;
        }

        List<JsonObject> found = new ArrayList<>();
        Set<String> seenPairs = new HashSet<>();

        if ("box".equals(mode) && args.length >= 8) {
            try {
                int x1 = Integer.parseInt(args[2]);
                int y1 = Integer.parseInt(args[3]);
                int z1 = Integer.parseInt(args[4]);
                int x2 = Integer.parseInt(args[5]);
                int y2 = Integer.parseInt(args[6]);
                int z2 = Integer.parseInt(args[7]);
                int minX = Math.min(x1, x2), maxX = Math.max(x1, x2);
                int minY = Math.min(y1, y2), maxY = Math.max(y1, y2);
                int minZ = Math.min(z1, z2), maxZ = Math.max(z1, z2);
                // 限制单次扫描包围盒体积 <= 8192 格（大仓库仅 693 格），避免主线程卡顿
                long vol = (long) (maxX - minX + 1) * (maxY - minY + 1) * (maxZ - minZ + 1);
                if (vol > 8192L) {
                    sender.sendMessage("[GC_CHEST_SCAN]" + reqId + ":1/1:{\"c\":[],\"err\":\"box_too_large\"}");
                    return true;
                }
                for (int y = minY; y <= maxY; y++) {
                    for (int x = minX; x <= maxX; x++) {
                        for (int z = minZ; z <= maxZ; z++) {
                            if (!world.isChunkLoaded(x >> 4, z >> 4)) continue;
                            if (!isSharedStorageMaterial(world.getBlockAt(x, y, z).getType())) continue;
                            JsonObject obj = inspectStorageContainerAt(world, x, y, z, seenPairs);
                            if (obj != null && !obj.has("m")) {
                                found.add(obj);
                                if (found.size() >= 64) break;
                            }
                        }
                        if (found.size() >= 64) break;
                    }
                    if (found.size() >= 64) break;
                }
            } catch (NumberFormatException ex) {
                sender.sendMessage("[GC_CHEST_SCAN]" + reqId + ":1/1:{\"c\":[],\"err\":\"bad_coords\"}");
                return true;
            }
        } else if ("pts".equals(mode)) {
            String[] tokens = args[2].split(";");
            int limit = Math.min(tokens.length, 32);
            for (int i = 0; i < limit; i++) {
                String[] xyz = tokens[i].split(",");
                if (xyz.length != 3) continue;
                try {
                    int x = Integer.parseInt(xyz[0]);
                    int y = Integer.parseInt(xyz[1]);
                    int z = Integer.parseInt(xyz[2]);
                    JsonObject obj = inspectStorageContainerAt(world, x, y, z, seenPairs);
                    if (obj != null) found.add(obj);
                } catch (NumberFormatException ignored) {
                }
            }
        } else {
            return false;
        }

        // 按每包最多 6 个箱子分片回传，避免单条系统消息超长
        int chunkSize = 6;
        int totalChunks = Math.max(1, (found.size() + chunkSize - 1) / chunkSize);
        for (int idx = 0; idx < totalChunks; idx++) {
            JsonObject payload = new JsonObject();
            JsonArray arr = new JsonArray();
            int from = idx * chunkSize;
            int to = Math.min(found.size(), from + chunkSize);
            for (int j = from; j < to; j++) {
                arr.add(found.get(j));
            }
            payload.add("c", arr);
            sender.sendMessage("[GC_CHEST_SCAN]" + reqId + ":" + (idx + 1) + "/" + totalChunks + ":" + payload.toString());
        }
        return true;
    }
}
