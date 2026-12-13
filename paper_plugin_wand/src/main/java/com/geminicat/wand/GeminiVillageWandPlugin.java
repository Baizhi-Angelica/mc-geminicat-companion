package com.geminicat.wand;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.destroystokyo.paper.event.player.PlayerArmorChangeEvent;
import com.google.gson.JsonParser;
import io.papermc.paper.event.player.PlayerTrackEntityEvent;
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
import org.bukkit.World;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeInstance;
import org.bukkit.block.Block;
import org.bukkit.block.BlockState;
import org.bukkit.block.Container;
import org.bukkit.block.data.BlockData;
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
import org.bukkit.entity.Entity;
import org.bukkit.entity.Item;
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
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.block.NotePlayEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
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
    private final List<MillBlockDef> millBlocks = new ArrayList<>();
    private final Map<String, MillFoodDef> millFoodsById = new LinkedHashMap<>();
    private final List<MillFoodDef> millFoods = new ArrayList<>();
    private final Map<String, MillGearDef> millGearById = new LinkedHashMap<>();
    private final List<MillGearDef> millGear = new ArrayList<>();

    private final Map<UUID, PreviewState> activePreviews = new ConcurrentHashMap<>();
    private final Map<UUID, TextDisplay> activeEmoteDisplays = new ConcurrentHashMap<>();
    private final Map<UUID, BukkitTask> activeEmoteTasks = new ConcurrentHashMap<>();
    private final Map<UUID, String> activeEmoteIds = new ConcurrentHashMap<>();
    private final Map<UUID, Long> activeOfferFoodUntil = new ConcurrentHashMap<>();
    private final Set<UUID> claimOfferInFlight = ConcurrentHashMap.newKeySet();
    private final Map<UUID, Long> maidInteractCooldowns = new ConcurrentHashMap<>();
    private int creeperPathTickCounter = 0;
    private final Set<UUID> demolishModePlayers = ConcurrentHashMap.newKeySet();
    private final Map<UUID, List<BlueprintSummary>> playerGuiLayouts = new ConcurrentHashMap<>();
    private final Map<UUID, Integer> playerGuiPages = new ConcurrentHashMap<>();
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
    private volatile String notreDameBuiltAt = "";
    private volatile String notreDameAnchor = "";
    private volatile boolean notreDamePendingGrant = false;
    private volatile boolean notreDameConfirmPending = false;
    private BukkitTask creeperRepelTask;
    private BukkitTask shopRestockTask;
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
        for (PreviewState state : new ArrayList<>(activePreviews.values())) {
            clearPreviewState(state);
        }
        activePreviews.clear();
        for (BukkitTask t : activeEmoteTasks.values()) {
            if (t != null) t.cancel();
        }
        activeEmoteTasks.clear();
        for (TextDisplay td : activeEmoteDisplays.values()) {
            if (td != null && td.isValid()) td.remove();
        }
        activeEmoteDisplays.clear();
        activeEmoteIds.clear();
        activeOfferFoodUntil.clear();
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
        giveWandIfMissing(player, true);
        return true;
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
        int durationTicks = 55;
        if (args.length >= 3) {
            try {
                durationTicks = Math.max(20, Math.min(260, Integer.parseInt(args[2])));
            } catch (NumberFormatException ignored) {
                durationTicks = 55;
            }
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
                bubbleText = "§6🍰 §d双手奉上~ 右键领取喵 ♡";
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
        final long offerUntilMs = "offer_food".equals(emoteId)
                ? (System.currentTimeMillis() + durationTicks * 50L)
                : 0L;
        if ("offer_food".equals(emoteId)) {
            activeOfferFoodUntil.put(uid, offerUntilMs);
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

        // 方案二自动双联动：兼容大小写检测服务端 CustomPlayerModels/CPM 插件或 /cpm 指令，同步触发 CPM 3D 骨骼与表情动画
        boolean hasCpm = Bukkit.getPluginCommand("cpm") != null || findCpmPlugin() != null;
        if (hasCpm) {
            try {
                Bukkit.dispatchCommand(Bukkit.getConsoleSender(), "cpm animate " + target.getName() + " " + emoteId);
            } catch (Exception ignored) {
                // ignore if CPM animation name not yet loaded
            }
        }

        final int maxSteps = Math.max(1, durationTicks / 2);
        final BukkitTask[] taskRef = new BukkitTask[1];
        BukkitTask followTask = new BukkitRunnable() {
            int step = 0;

            @Override
            public void run() {
                step++;
                if (!target.isOnline() || !display.isValid() || step >= maxSteps) {
                    if (display.isValid()) {
                        display.remove();
                    }
                    activeEmoteDisplays.remove(uid, display);
                    if (taskRef[0] != null) {
                        activeEmoteTasks.remove(uid, taskRef[0]);
                    }
                    activeEmoteIds.remove(uid, emoteId);
                    if ("offer_food".equals(emoteId)) {
                        activeOfferFoodUntil.remove(uid, offerUntilMs);
                    }
                    cancel();
                    return;
                }
                if ("offer_food".equals(emoteId) && hasCpm && step > 0 && step % 28 == 0 && step < maxSteps - 4) {
                    try {
                        Bukkit.dispatchCommand(Bukkit.getConsoleSender(), "cpm animate " + target.getName() + " offer_food");
                    } catch (Exception ignored) {
                    }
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
        String fileName = "starry_dress".equals(variant) ? "starry_dress.b64" : "kimono.b64";
        File overrideFile = new File(new File(getDataFolder(), "cpm_skins"), fileName);
        if (overrideFile.isFile()) {
            try {
                String txt = Files.readString(overrideFile.toPath(), StandardCharsets.UTF_8).trim();
                if (!txt.isEmpty()) return txt;
            } catch (java.io.IOException ignored) {
            }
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

    private static boolean hasNonElytraArmor(Player botPlayer) {
        ItemStack head = botPlayer.getInventory().getHelmet();
        if (head != null && !head.getType().isAir()) {
            return true;
        }
        ItemStack chest = botPlayer.getInventory().getChestplate();
        if (chest != null && !chest.getType().isAir() && chest.getType() != Material.ELYTRA) {
            return true;
        }
        ItemStack legs = botPlayer.getInventory().getLeggings();
        if (legs != null && !legs.getType().isAir()) {
            return true;
        }
        ItemStack feet = botPlayer.getInventory().getBoots();
        return feet != null && !feet.getType().isAir();
    }

    /**
     * 对其他在线玩家隐藏 GeminiCat 的四件护甲外观渲染（保留全部真实护甲防御与附魔；鞘翅飞行时保留鞘翅可见）。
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

        if (hideBotArmor) {
            packetMap.put(EquipmentSlot.HEAD, air);
            ItemStack chest = botPlayer.getInventory().getChestplate();
            if (chest != null && chest.getType() == Material.ELYTRA) {
                packetMap.put(EquipmentSlot.CHEST, chest);
            } else {
                packetMap.put(EquipmentSlot.CHEST, air);
            }
            packetMap.put(EquipmentSlot.LEGS, air);
            packetMap.put(EquipmentSlot.FEET, air);
        } else {
            ItemStack head = botPlayer.getInventory().getHelmet();
            ItemStack chest = botPlayer.getInventory().getChestplate();
            ItemStack legs = botPlayer.getInventory().getLeggings();
            ItemStack feet = botPlayer.getInventory().getBoots();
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
            sender.sendMessage("Usage: /geminicat_skin <player> <kimono|starry_dress|vanilla>");
            return true;
        }
        Player target = Bukkit.getPlayerExact(args[0]);
        if (target == null || !target.isOnline()) {
            sender.sendMessage("Target player not online: " + args[0]);
            return true;
        }
        String variant = args[1].toLowerCase(Locale.ROOT).trim();
        if (!"kimono".equals(variant) && !"starry_dress".equals(variant) && !"vanilla".equals(variant)) {
            sender.sendMessage("Unknown skin variant: " + variant);
            return true;
        }

        if ("vanilla".equals(variant)) {
            boolean ok = applyCpmSkinViaReflection(target, null, false, true);
            if (!ok) {
                try {
                    Bukkit.dispatchCommand(Bukkit.getConsoleSender(), "cpm setskin -r " + target.getName());
                    ok = true;
                } catch (Exception ignored) {
                }
            }
            if (ok) {
                getLogger().info("Reset CPM 3D skin to vanilla 2D for " + target.getName());
            } else {
                getLogger().warning("CPM plugin not installed; could not reset 3D skin for " + target.getName());
            }
            return true;
        }

        String b64 = loadBundledCpmSkinBase64(variant);
        if (b64 == null) {
            getLogger().warning("Missing bundled CPM Base64 skin for variant: " + variant);
            sender.sendMessage("Missing bundled CPM skin data for: " + variant);
            return true;
        }

        boolean ok = applyCpmSkinViaReflection(target, b64, true, true);
        if (ok) {
            getLogger().info("Applied CPM 3D skin '" + variant + "' to " + target.getName() + " (" + b64.length() + " b64 chars).");
        } else {
            getLogger().warning("CPM plugin unavailable or reflection failed for variant '" + variant + "'.");
        }
        return true;
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onBlockPhysics(BlockPhysicsEvent event) {
        if (isMillenaireCustomBlock(event.getBlock())) {
            event.setCancelled(true);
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
            Block placed = event.getBlockPlaced();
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
        Long offerUntil = activeOfferFoodUntil.get(botUid);
        if (offerUntil != null && now > offerUntil) {
            activeOfferFoodUntil.remove(botUid, offerUntil);
            offerUntil = null;
        }
        if (offerUntil != null && now <= offerUntil && !player.isSneaking()) {
            event.setCancelled(true);
            if (!claimOfferInFlight.add(botUid)) {
                return;
            }
            maidInteractCooldowns.put(playerUid, now);
            claimOfferFromBotAsync(playerUid, playerName, botUid, botName);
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

    private static boolean isClaimedResponse(String body) {
        if (body == null || body.isBlank()) {
            return false;
        }
        try {
            JsonElement el = JsonParser.parseString(body);
            if (el.isJsonObject()) {
                JsonObject obj = el.getAsJsonObject();
                if (obj.has("claimed") && !obj.get("claimed").isJsonNull()) {
                    JsonElement claimedEl = obj.get("claimed");
                    if (claimedEl.isJsonPrimitive()) {
                        if (claimedEl.getAsJsonPrimitive().isBoolean()) {
                            return claimedEl.getAsBoolean();
                        }
                        return "true".equalsIgnoreCase(claimedEl.getAsString().trim());
                    }
                }
            }
        } catch (Exception ignored) {
        }
        String compact = body.replaceAll("\\s+", "").toLowerCase(Locale.ROOT);
        return compact.contains("\"claimed\":true");
    }

    private void claimOfferFromBotAsync(UUID playerUid, String playerName, UUID botUid, String botName) {
        JsonObject payload = new JsonObject();
        payload.addProperty("kind", "claim_offer");
        payload.addProperty("player", playerName != null ? playerName : "");
        payload.addProperty("itemName", "");
        payload.addProperty("alcoholic", false);
        Bukkit.getScheduler().runTaskAsynchronously(this, () -> {
            boolean claimed = false;
            try {
                HttpRequest req = HttpRequest.newBuilder()
                        .uri(URI.create(botBaseUrl + "/maid/interaction"))
                        .timeout(Duration.ofSeconds(3))
                        .header("Content-Type", "application/json; charset=utf-8")
                        .POST(HttpRequest.BodyPublishers.ofString(gson.toJson(payload), StandardCharsets.UTF_8))
                        .build();
                HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
                if (resp != null && resp.statusCode() >= 200 && resp.statusCode() < 300) {
                    claimed = isClaimedResponse(resp.body());
                }
            } catch (Exception ignored) {
                claimed = false;
            }
            if (!isEnabled()) {
                claimOfferInFlight.remove(botUid);
                return;
            }
            final boolean wasClaimed = claimed;
            try {
                Bukkit.getScheduler().runTask(this, () -> {
                    claimOfferInFlight.remove(botUid);
                    activeOfferFoodUntil.remove(botUid);
                    if (!isEnabled() || !wasClaimed) {
                        return;
                    }
                    if ("offer_food".equals(activeEmoteIds.get(botUid))) {
                        activeEmoteIds.remove(botUid, "offer_food");
                        BukkitTask prevTask = activeEmoteTasks.remove(botUid);
                        if (prevTask != null) {
                            prevTask.cancel();
                        }
                        TextDisplay prevDisplay = activeEmoteDisplays.remove(botUid);
                        if (prevDisplay != null && prevDisplay.isValid()) {
                            prevDisplay.remove();
                        }
                    }
                    Player onlinePlayer = Bukkit.getPlayer(playerUid);
                    Player onlineBot = Bukkit.getPlayer(botUid);
                    if (onlineBot != null && onlineBot.isOnline()) {
                        Location botLoc = onlineBot.getLocation();
                        onlineBot.getWorld().spawnParticle(Particle.HEART, botLoc.clone().add(0.0, 2.0, 0.0), 8, 0.4, 0.25, 0.4, 0.02);
                        onlineBot.getWorld().playSound(botLoc, Sound.ENTITY_CAT_PURREOW, 0.8f, 1.3f);
                    }
                    if (onlinePlayer != null && onlinePlayer.isOnline()) {
                        onlinePlayer.getWorld().playSound(onlinePlayer.getLocation(), Sound.ENTITY_ITEM_PICKUP, 0.7f, 1.15f);
                        onlinePlayer.sendActionBar("§d♡ 接过了 " + botName + " 双手奉上的美味~");
                    }
                });
            } catch (Exception ignored) {
                claimOfferInFlight.remove(botUid);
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
                if (notreDamePendingGrant && !notreDameWandGranted && !notreDameWandConsumed && !isGeminiCatBot(player)) {
                    tryUnlockNotreDameMilestone(player, player.getLocation(), "pending_join_grant");
                }
            }
        }, 20L);
    }

    @EventHandler
    public void onPlayerQuit(PlayerQuitEvent event) {
        UUID uid = event.getPlayer().getUniqueId();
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
        activeOfferFoodUntil.remove(uid);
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

    @EventHandler
    public void onPlayerInteract(PlayerInteractEvent event) {
        ItemStack item = event.getItem();
        if (event.getAction() == Action.RIGHT_CLICK_BLOCK
                && isMillenaireCustomBlock(event.getClickedBlock())
                && !isVillageWand(item)
                && !isNotreDameWand(item)) {
            event.setUseInteractedBlock(Event.Result.DENY);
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
                sendUpgradeBuildingAction(player, hitRegion, clicked.getLocation());
                return;
            }
            startUpgradePreview(player, hitRegion, clicked.getLocation());
            return;
        }

        Location anchor = new Location(clicked.getWorld(), clicked.getX(), clicked.getY() + 1.0, clicked.getZ());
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
                && existing.anchor().distanceSquared(anchor) <= 9.0) {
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
            player.sendActionBar("§a✔ 已确认开工/升级指令，正在通知猫猫建筑师...");
            sendBuildOrUpgradeAction(player, bp, existing.anchor(), existing.lookDir(), existing.doorFacing());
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
                updateHeldWandBlueprint(player, chosen);
                player.playSound(player.getLocation(), Sound.UI_BUTTON_CLICK, 1.0f, 1.1f);
                player.sendMessage("§6[营造权杖] §f已选择蓝图: §e" + chosen.name + " §7(" + chosen.id + ", " + chosen.width + "x" + chosen.height + "x" + chosen.depth + ")");
                player.closeInventory();
            }
            return;
        }

        player.playSound(player.getLocation(), Sound.UI_BUTTON_CLICK, 1.0f, 1.0f);
        String selectedBp = getSelectedBlueprintFromInventory(player);
        PreviewState preview = activePreviews.get(player.getUniqueId());

        switch (slot) {
            case 45 -> {
                if (page > 0) {
                    playerGuiPages.put(player.getUniqueId(), page - 1);
                    renderGuiOnMainThread(player, items);
                }
            }
            case 46 -> {
                player.closeInventory();
                BlueprintSummary chosenBp = findBlueprint(selectedBp);
                if (chosenBp == null) {
                    player.sendMessage("§c蓝图目录尚未加载，请稍后再试。");
                    return;
                }
                if (preview == null) {
                    Location loc = player.getLocation().getBlock().getLocation();
                    String lookDir = yawToCardinal(player.getLocation().getYaw());
                    String doorFacing = oppositeCardinal(lookDir);
                    sendBuildOrUpgradeAction(player, chosenBp, loc, lookDir, doorFacing);
                } else if (preview.upgradeRegionId() != null) {
                    clearPreview(player.getUniqueId());
                    ProtectedRegion hitRegion = protectedRegions.get(preview.upgradeRegionId());
                    if (hitRegion != null) {
                        sendUpgradeBuildingAction(player, hitRegion, preview.anchor());
                    } else {
                        sendSimpleAction(player, "upgrade_nearest", selectedBp);
                    }
                } else {
                    clearPreview(player.getUniqueId());
                    sendBuildOrUpgradeAction(player, chosenBp, preview.anchor(), preview.lookDir(), preview.doorFacing());
                }
            }
            case 47 -> {
                player.closeInventory();
                giveMillBlockSamplePack(player, 16);
            }
            case 48 -> {
                player.closeInventory();
                sendSimpleAction(player, "upgrade_nearest", selectedBp);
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

        PreviewState state = new PreviewState(bp.id, null, null, anchor, lookDir, doorFacing, System.currentTimeMillis(), runnable, holograms);
        activePreviews.put(player.getUniqueId(), state);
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
            if (!region.containsStrict(clicked)) {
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

        PreviewState state = new PreviewState("", region.id(), null, clickedLoc, "north", "south", System.currentTimeMillis(), runnable, holograms);
        activePreviews.put(player.getUniqueId(), state);
        String query = "buildingId=" + URLEncoder.encode(region.id(), StandardCharsets.UTF_8)
                + "&maxBlocks=" + MAX_HOLOGRAM_BLOCKS;
        fetchAndSpawnHologram(player, state, clickedLoc.getWorld(), region.minX(), region.minY(), region.minZ(), query, UPGRADE_HOLOGRAM_GLOW);

        player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_CHIME, 0.8f, 1.45f);
        player.sendActionBar("§d✦ 全息预览升级 [" + region.name() + "] — 12秒内再次右键该建筑确认升级 (Lv+1)");
        player.sendMessage("§6[营造权杖] §d检测到已建建筑 §f" + region.name()
                + " §7(X:" + region.minX() + "~" + region.maxX() + " Y:" + region.minY() + "~" + region.maxY() + " Z:" + region.minZ() + "~" + region.maxZ()
                + ")。§a12秒内再次右键该建筑确认升级 (Lv+1)，§7如需新建请右键建筑外空地。");
    }

    private void sendUpgradeBuildingAction(Player player, ProtectedRegion region, Location clickedLoc) {
        World targetWorld = clickedLoc != null && clickedLoc.getWorld() != null
                ? clickedLoc.getWorld()
                : Bukkit.getWorld(region.world());
        if (!isNotreDameRegion(region) && intersectsProtectedNotreDame(
                targetWorld,
                region.minX(), region.minY(), region.minZ(),
                region.maxX(), region.maxY(), region.maxZ(),
                NOTRE_DAME_ADJACENCY_MARGIN)) {
            notifyNotreDameProtected(player, "该建筑紧邻巴黎圣母院保护区，为防止升级施工波及世界奇观已拦截！");
            return;
        }
        String worldName = targetWorld != null ? targetWorld.getName() : region.world();
        JsonObject payload = new JsonObject();
        payload.addProperty("action", "upgrade_building");
        payload.addProperty("player", player.getName());
        payload.addProperty("buildingId", region.id());
        payload.addProperty("world", worldName);
        JsonObject anchorObj = new JsonObject();
        anchorObj.addProperty("x", region.minX());
        anchorObj.addProperty("y", region.minY());
        anchorObj.addProperty("z", region.minZ());
        payload.add("anchor", anchorObj);
        if (clickedLoc != null) {
            JsonObject clickedObj = new JsonObject();
            clickedObj.addProperty("x", clickedLoc.getBlockX());
            clickedObj.addProperty("y", clickedLoc.getBlockY());
            clickedObj.addProperty("z", clickedLoc.getBlockZ());
            payload.add("clickedPos", clickedObj);
        }
        postWandAction(player, payload, region);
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

        PreviewState state = new PreviewState("", null, region.id(), clickedLoc, "north", "south", System.currentTimeMillis(), runnable, holograms);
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
        final UUID targetWorldUid = initialWorld.getUID();
        final String worldName = initialWorld.getName();
        final UUID playerUid = player.getUniqueId();

        JsonObject payload = new JsonObject();
        payload.addProperty("action", "demolish_building");
        payload.addProperty("player", player.getName());
        payload.addProperty("buildingId", region.id());
        payload.addProperty("world", worldName);
        JsonObject anchorObj = new JsonObject();
        anchorObj.addProperty("x", region.minX());
        anchorObj.addProperty("y", region.minY());
        anchorObj.addProperty("z", region.minZ());
        payload.add("anchor", anchorObj);
        if (clickedLoc != null) {
            JsonObject clickedObj = new JsonObject();
            clickedObj.addProperty("x", clickedLoc.getBlockX());
            clickedObj.addProperty("y", clickedLoc.getBlockY());
            clickedObj.addProperty("z", clickedLoc.getBlockZ());
            payload.add("clickedPos", clickedObj);
        }

        HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(botBaseUrl + "/wand/action"))
                .timeout(Duration.ofSeconds(5))
                .header("Content-Type", "application/json; charset=utf-8")
                .POST(HttpRequest.BodyPublishers.ofString(gson.toJson(payload), StandardCharsets.UTF_8))
                .build();

        httpClient.sendAsync(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8))
                .whenComplete((resp, err) -> {
                    if (!isEnabled()) {
                        return;
                    }
                    Bukkit.getScheduler().runTask(this, () -> {
                        if (!isEnabled()) {
                            return;
                        }
                        if (err != null || resp == null || resp.statusCode() < 200 || resp.statusCode() >= 300) {
                            if (player.isOnline()) {
                                String reason = (err != null || resp == null)
                                        ? ("无法连接猫猫 Bot (" + botBaseUrl + ")")
                                        : extractMessage(resp.body(), resp.statusCode());
                                player.sendMessage("§c[营造权杖] 拆除「" + region.name() + "」失败：" + reason + "（已中止拆除，建筑与保护区未修改）。");
                            }
                            return;
                        }

                        int minX = region.minX();
                        int minY = region.minY();
                        int minZ = region.minZ();
                        int maxX = region.maxX();
                        int maxY = region.maxY();
                        int maxZ = region.maxZ();
                        int fallbackOffset = -1;
                        String regionId = region.id();
                        int atIdx = regionId != null ? regionId.indexOf('@') : -1;
                        if (atIdx > 0) {
                            BlueprintSummary matchedBp = findBlueprint(regionId.substring(0, atIdx));
                            if (matchedBp != null) {
                                fallbackOffset = Math.min(0, matchedBp.groundLevel);
                            }
                        }
                        int grassY = region.minY() - fallbackOffset - 1;

                        try {
                            JsonElement el = JsonParser.parseString(resp.body());
                            if (el.isJsonObject()) {
                                JsonObject obj = el.getAsJsonObject();
                                if (hasNonNull(obj, "bounds") && obj.get("bounds").isJsonObject()) {
                                    JsonObject b = obj.getAsJsonObject("bounds");
                                    if (hasNonNull(b, "minX") && hasNonNull(b, "minY") && hasNonNull(b, "minZ")
                                            && hasNonNull(b, "maxX") && hasNonNull(b, "maxY") && hasNonNull(b, "maxZ")) {
                                        minX = b.get("minX").getAsInt();
                                        minY = b.get("minY").getAsInt();
                                        minZ = b.get("minZ").getAsInt();
                                        maxX = b.get("maxX").getAsInt();
                                        maxY = b.get("maxY").getAsInt();
                                        maxZ = b.get("maxZ").getAsInt();
                                    }
                                    if (hasNonNull(b, "grassY")) {
                                        grassY = b.get("grassY").getAsInt();
                                    }
                                }
                            }
                        } catch (Exception ignored) {
                        }

                        World liveWorld = Bukkit.getWorld(targetWorldUid);
                        if (liveWorld == null) {
                            liveWorld = Bukkit.getWorld(worldName);
                        }
                        if (liveWorld == null) {
                            Player onlinePlayer = Bukkit.getPlayer(playerUid);
                            if (onlinePlayer != null && onlinePlayer.isOnline()) {
                                onlinePlayer.playSound(onlinePlayer.getLocation(), Sound.ENTITY_VILLAGER_NO, 0.8f, 0.9f);
                                onlinePlayer.sendMessage("§c[营造权杖] 拆除「" + region.name() + "」失败：目标世界「" + worldName + "」未加载或已卸载，未执行方块清理与保护区移除。");
                            }
                            return;
                        }
                        if (intersectsProtectedNotreDame(
                                liveWorld,
                                minX, Math.min(minY, grassY), minZ,
                                maxX, Math.max(maxY, grassY) + 2, maxZ,
                                NOTRE_DAME_ADJACENCY_MARGIN)) {
                            Player onlinePlayer = Bukkit.getPlayer(playerUid);
                            notifyNotreDameProtected(onlinePlayer, "拆除范围紧邻或重叠巴黎圣母院保护区，已中止方块清理以保护世界奇观！");
                            return;
                        }

                        protectedRegions.remove(region.id());
                        saveProtectedRegions();
                        if (shopBuildings.remove(region.id()) != null) {
                            saveShopBuildings();
                        }

                        demolishAreaToGrass(
                                liveWorld,
                                minX, minY, minZ,
                                maxX, maxY, maxZ,
                                grassY,
                                playerUid,
                                region.name()
                        );
                    });
                });
    }

    private static boolean isPossibleContainer(Material mat) {
        return switch (mat) {
            case CHEST, TRAPPED_CHEST, BARREL, FURNACE, BLAST_FURNACE, SMOKER,
                    HOPPER, DROPPER, DISPENSER, BREWING_STAND, SHULKER_BOX,
                    WHITE_SHULKER_BOX, ORANGE_SHULKER_BOX, MAGENTA_SHULKER_BOX, LIGHT_BLUE_SHULKER_BOX,
                    YELLOW_SHULKER_BOX, LIME_SHULKER_BOX, PINK_SHULKER_BOX, GRAY_SHULKER_BOX,
                    LIGHT_GRAY_SHULKER_BOX, CYAN_SHULKER_BOX, PURPLE_SHULKER_BOX, BLUE_SHULKER_BOX,
                    BROWN_SHULKER_BOX, GREEN_SHULKER_BOX, RED_SHULKER_BOX, BLACK_SHULKER_BOX,
                    CHISELED_BOOKSHELF, DECORATED_POT, CRAFTER -> true;
            default -> false;
        };
    }

    private static void rescueContainerContentsIfPresent(
            Block block,
            int grassY,
            Set<UUID> preservedDropIds,
            int[] rescuedStats
    ) {
        if (!isPossibleContainer(block.getType())) {
            return;
        }
        BlockState state = block.getState(false);
        if (state instanceof Container container) {
            Inventory inv = container.getInventory();
            List<ItemStack> nonEmptyItems = new ArrayList<>();
            for (ItemStack item : inv.getContents()) {
                if (item != null && !item.getType().isAir() && item.getAmount() > 0) {
                    nonEmptyItems.add(item.clone());
                }
            }
            inv.clear();
            if (!nonEmptyItems.isEmpty()) {
                rescuedStats[0]++;
                World world = block.getWorld();
                Location dropLoc = new Location(
                        world,
                        block.getX() + 0.5,
                        Math.max(block.getY(), grassY + 1) + 0.25,
                        block.getZ() + 0.5
                );
                for (ItemStack item : nonEmptyItems) {
                    Item dropped = world.dropItemNaturally(dropLoc, item);
                    preservedDropIds.add(dropped.getUniqueId());
                    rescuedStats[1]++;
                }
            }
        }
    }

    private void demolishAreaToGrass(
            World world,
            int rawMinX,
            int rawMinY,
            int rawMinZ,
            int rawMaxX,
            int rawMaxY,
            int rawMaxZ,
            int grassY,
            UUID playerUid,
            String regionName
    ) {
        if (world == null || Bukkit.getWorld(world.getUID()) == null) {
            Player onlinePlayer = playerUid != null ? Bukkit.getPlayer(playerUid) : null;
            if (onlinePlayer != null && onlinePlayer.isOnline()) {
                onlinePlayer.playSound(onlinePlayer.getLocation(), Sound.ENTITY_VILLAGER_NO, 0.8f, 0.9f);
                onlinePlayer.sendMessage("§c[营造权杖] 拆除「" + regionName + "」失败：目标世界未加载，未执行方块清理。");
            }
            return;
        }
        int minX = Math.min(rawMinX, rawMaxX);
        int maxX = Math.max(rawMinX, rawMaxX);
        int minY = Math.min(rawMinY, rawMaxY);
        int maxY = Math.max(rawMinY, rawMaxY);
        int minZ = Math.min(rawMinZ, rawMaxZ);
        int maxZ = Math.max(rawMinZ, rawMaxZ);

        int clearTopY = Math.min(world.getMaxHeight() - 1, Math.max(maxY, grassY) + 2);
        int clearBottomY = grassY + 1;
        int fillBottomY = Math.max(world.getMinHeight(), Math.min(minY, grassY));
        int fillTopY = Math.min(world.getMaxHeight() - 1, grassY);

        final UUID worldUid = world.getUID();
        final String worldName = world.getName();
        final Set<UUID> preservedDropIds = new HashSet<>();
        final int[] rescuedStats = new int[2]; // [0] = non-empty containers, [1] = item stacks
        final int blocksPerTick = 2500;
        new BukkitRunnable() {
            int phase = (clearTopY >= clearBottomY) ? 0 : ((fillBottomY <= fillTopY) ? 1 : 2);
            int cy = clearTopY;
            int cx = minX;
            int cz = minZ;
            int fx = minX;
            int fz = minZ;
            int fy = fillBottomY;

            @Override
            public void run() {
                if (!isEnabled()) {
                    cancel();
                    return;
                }
                if (Bukkit.getWorld(worldUid) == null) {
                    cancel();
                    Player onlinePlayer = playerUid != null ? Bukkit.getPlayer(playerUid) : null;
                    if (onlinePlayer != null && onlinePlayer.isOnline()) {
                        onlinePlayer.playSound(onlinePlayer.getLocation(), Sound.ENTITY_VILLAGER_NO, 0.8f, 0.9f);
                        onlinePlayer.sendMessage("§c[营造权杖] 拆除「" + regionName + "」中断：目标世界「" + worldName + "」已卸载，拆除未完成。");
                    }
                    return;
                }
                int processed = 0;

                // 1) 从上到下分帧清空建筑本体与上方残留（若遇非空容器则安全掉落物品，不静默销毁）
                if (phase == 0) {
                    while (processed < blocksPerTick && cy >= clearBottomY) {
                        Block block = world.getBlockAt(cx, cy, cz);
                        if (!block.getType().isAir()) {
                            rescueContainerContentsIfPresent(block, grassY, preservedDropIds, rescuedStats);
                            block.setType(Material.AIR, false);
                        }
                        processed++;
                        cz++;
                        if (cz > maxZ) {
                            cz = minZ;
                            cx++;
                            if (cx > maxX) {
                                cx = minX;
                                cy--;
                            }
                        }
                    }
                    if (cy < clearBottomY) {
                        phase = (fillBottomY <= fillTopY) ? 1 : 2;
                    }
                }

                // 2) 分帧回填地下室/地基为泥土，并将地表层恢复为草方块
                if (phase == 1) {
                    while (processed < blocksPerTick && fx <= maxX) {
                        Block block = world.getBlockAt(fx, fy, fz);
                        rescueContainerContentsIfPresent(block, grassY, preservedDropIds, rescuedStats);
                        if (fy < grassY) {
                            block.setType(Material.DIRT, false);
                        } else if (fy == grassY) {
                            block.setType(Material.GRASS_BLOCK, false);
                        }
                        processed++;
                        fy++;
                        if (fy > fillTopY) {
                            fy = fillBottomY;
                            fz++;
                            if (fz > maxZ) {
                                fz = minZ;
                                fx++;
                            }
                        }
                    }
                    if (fx > maxX) {
                        phase = 2;
                    }
                }

                // 3) 仅清理严格位于建筑精确范围 [minX..maxX, minY..maxY, minZ..maxZ] 内的零散掉落物（不误删周边掉落物及安全抢救出的容器物品）
                if (phase == 2) {
                    BoundingBox exactBox = BoundingBox.of(
                            new Vector(minX, minY, minZ),
                            new Vector(maxX + 1, maxY + 1, maxZ + 1)
                    );
                    for (Entity entity : world.getNearbyEntities(exactBox)) {
                        if (entity instanceof Item dropped) {
                            if (preservedDropIds.contains(dropped.getUniqueId())) {
                                continue;
                            }
                            Location itemLoc = dropped.getLocation();
                            int ix = itemLoc.getBlockX();
                            int iy = itemLoc.getBlockY();
                            int iz = itemLoc.getBlockZ();
                            if (ix >= minX && ix <= maxX
                                    && iy >= minY && iy <= maxY
                                    && iz >= minZ && iz <= maxZ) {
                                dropped.remove();
                            }
                        }
                    }
                    cancel();
                    Player onlinePlayer = playerUid != null ? Bukkit.getPlayer(playerUid) : null;
                    if (onlinePlayer != null && onlinePlayer.isOnline()) {
                        onlinePlayer.playSound(onlinePlayer.getLocation(), Sound.BLOCK_BELL_USE, 0.8f, 0.85f);
                        onlinePlayer.sendMessage("§6[营造权杖] §a已彻底拆除「" + regionName + "」并将该区域恢复为草地（已自动关闭拆除模式，保护区已解除）。");
                        if (rescuedStats[0] > 0) {
                            onlinePlayer.sendMessage("§6[营造权杖] §e检测到 " + rescuedStats[0] + " 个非空容器，已安全掉落其中 " + rescuedStats[1] + " 组物品至原地（未销毁），请及时拾取！");
                        }
                    }
                }
            }
        }.runTaskTimer(this, 0L, 1L);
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
                if (bp.shopSummary != null && !bp.shopSummary.isBlank()) {
                    lore.add("§6✦ 屋箱定时补货: §f" + bp.shopSummary);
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
        inv.setItem(46, makeToolbarItem(Material.EMERALD_BLOCK, "§a▶ 在当前预览锚点立即开工", List.of("§7发送开工指令给猫猫 Bot", "§7如未预览则使用当前脚下坐标")));
        inv.setItem(47, makeToolbarItem(Material.BRICKS, "§e🧱 领取千年村庄古建方块样品包", List.of("§7获得 5 种经典千年村庄原生建材 x16", "§7含诺曼木筋墙、茅草、拜占庭马赛克、和风纸格墙")));
        inv.setItem(48, makeToolbarItem(Material.NETHER_STAR, "§b▲ 升级最近/指向的村庄建筑 (Lv+1)", List.of("§7对附近已建成的村庄建筑执行下一级升级")));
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

    private void sendBuildOrUpgradeAction(Player player, BlueprintSummary bp, Location clickedAbove, String lookDir, String doorFacing) {
        int[] box = computeBoundingBox(clickedAbove, bp, lookDir, doorFacing);
        if (!NOTRE_DAME_ID.equalsIgnoreCase(bp.id) && intersectsProtectedNotreDame(
                clickedAbove.getWorld(),
                box[0], box[2], box[4],
                box[1], box[3], box[5],
                NOTRE_DAME_ADJACENCY_MARGIN)) {
            notifyNotreDameProtected(player, "建造范围过近或重叠巴黎圣母院保护区（需保留至少 " + NOTRE_DAME_ADJACENCY_MARGIN + " 格间距），已取消开工！");
            return;
        }
        String worldName = clickedAbove.getWorld() != null ? clickedAbove.getWorld().getName() : "world";
        JsonObject payload = new JsonObject();
        payload.addProperty("action", "build_or_upgrade");
        payload.addProperty("player", player.getName());
        payload.addProperty("blueprintId", bp.id);
        payload.addProperty("world", worldName);
        JsonObject anchorObj = new JsonObject();
        anchorObj.addProperty("x", box[0]);
        anchorObj.addProperty("y", box[2]);
        anchorObj.addProperty("z", box[4]);
        payload.add("anchor", anchorObj);
        JsonObject clickedObj = new JsonObject();
        clickedObj.addProperty("x", clickedAbove.getBlockX());
        clickedObj.addProperty("y", clickedAbove.getBlockY());
        clickedObj.addProperty("z", clickedAbove.getBlockZ());
        payload.add("clickedPos", clickedObj);
        JsonObject boxObj = new JsonObject();
        boxObj.addProperty("minX", box[0]);
        boxObj.addProperty("maxX", box[1]);
        boxObj.addProperty("minY", box[2]);
        boxObj.addProperty("maxY", box[3]);
        boxObj.addProperty("minZ", box[4]);
        boxObj.addProperty("maxZ", box[5]);
        payload.add("box", boxObj);
        payload.addProperty("facing", doorFacing);
        payload.addProperty("lookDir", lookDir);

        ProtectedRegion fallbackRegion = new ProtectedRegion(
                bp.id + "@" + box[0] + "," + box[2] + "," + box[4],
                bp.name,
                worldName,
                box[0], box[2], box[4],
                box[1], box[3], box[5],
                DEFAULT_BUILDING_BUFFER,
                Instant.now().toString()
        );
        postWandAction(player, payload, fallbackRegion);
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
        postWandAction(player, payload, null);
    }

    private void postWandAction(Player player, JsonObject payload, ProtectedRegion fallbackBuildRegion) {
        HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(botBaseUrl + "/wand/action"))
                .timeout(Duration.ofSeconds(5))
                .header("Content-Type", "application/json; charset=utf-8")
                .POST(HttpRequest.BodyPublishers.ofString(gson.toJson(payload), StandardCharsets.UTF_8))
                .build();

        httpClient.sendAsync(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8))
                .whenComplete((resp, err) -> {
                    if (!isEnabled()) {
                        return;
                    }
                    Bukkit.getScheduler().runTask(this, () -> {
                        if (!isEnabled() || !player.isOnline()) {
                            return;
                        }
                    if (err != null || resp == null) {
                        player.sendMessage("§c[营造权杖] 无法连接猫猫 Bot (" + botBaseUrl + ")，请确认 Bot 正在运行。");
                        return;
                    }
                    String message = extractMessage(resp.body(), resp.statusCode());
                    if (resp.statusCode() >= 200 && resp.statusCode() < 300) {
                        ProtectedRegion registered = tryRegisterRegionFromBotResponse(resp.body(), fallbackBuildRegion, player.getWorld().getName());
                        if (registered != null) {
                            player.sendMessage("§6[营造权杖] §a" + message + " §7(已自动注册防爆保护区，缓冲 +" + registered.buffer + " 格)");
                        } else {
                            player.sendMessage("§6[营造权杖] §a" + message);
                        }
                    } else {
                        player.sendMessage("§6[营造权杖] §c" + message);
                    }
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
        if (bp == null && !cachedCatalog.isEmpty()) {
            bp = cachedCatalog.get(0);
        }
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
        if (item == null || !item.hasItemMeta()) {
            return "norman_lumberman";
        }
        ItemMeta meta = item.getItemMeta();
        if (meta == null) {
            return "norman_lumberman";
        }
        String val = meta.getPersistentDataContainer().get(blueprintKey, PersistentDataType.STRING);
        return (val != null && !val.isBlank()) ? val : "norman_lumberman";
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
                new BlueprintSummary("japanese_peasant", "和风农家町屋", "japanese", "BAMBOO", 12, 8, 11, 5, 0, -1, "houses", "", ""),
                new BlueprintSummary("japanese_lookout", "和风木造望楼", "japanese", "LANTERN", 17, 9, 13, 3, 0, -1, "houses", "", ""),
                new BlueprintSummary("byzantine_architect", "拜占庭建筑师邸宅", "byzantines", "BRICKS", 11, 11, 10, 5, 2, -1, "houses", "", ""),
                new BlueprintSummary("mayan_house", "玛雅石雕民居", "mayan", "MOSSY_STONE_BRICKS", 8, 6, 11, 3, 2, -1, "houses", "", ""),
                new BlueprintSummary("byzantine_taverna", "拜占庭马赛克酒馆", "byzantines", "CHEST", 19, 9, 22, 5, 3, -1, "houses", "", ""),
                new BlueprintSummary("indian_sculptor", "拉杰普特雕花白砖工坊", "indian", "CHISELED_SANDSTONE", 10, 8, 10, 2, 2, -1, "houses", "", ""),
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
                new BlueprintSummary("geminicat_warehouse", "猫猫共享大仓库", "geminicat", "CHEST", 11, 7, 9, 2, 0, -1, "storage", "", "")
        );
    }

    private static final class WandGuiHolder implements InventoryHolder {
        @Override
        public Inventory getInventory() {
            return null;
        }
    }

    private record PreviewState(String blueprintId, String upgradeRegionId, String demolishRegionId, Location anchor, String lookDir, String doorFacing, long timestampMs, BukkitRunnable task, List<BlockDisplay> holograms) {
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

    private void writeJsonFileAtomically(File targetFile, String jsonContent, String label, boolean forceSync) {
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

    private ProtectedRegion tryRegisterRegionFromBotResponse(String body, ProtectedRegion fallbackRegion, String defaultWorld) {
        ProtectedRegion chosen = fallbackRegion;
        try {
            JsonElement el = JsonParser.parseString(body);
            if (el.isJsonObject()) {
                JsonObject obj = el.getAsJsonObject();
                if (hasNonNull(obj, "protectedRegion") && obj.get("protectedRegion").isJsonObject()) {
                    JsonObject r = obj.getAsJsonObject("protectedRegion");
                    String id = hasNonNull(r, "id") ? r.get("id").getAsString() : "";
                    String name = hasNonNull(r, "name") ? r.get("name").getAsString() : id;
                    String world = hasNonNull(r, "world") ? r.get("world").getAsString() : defaultWorld;
                    if (!id.isBlank()
                            && hasNonNull(r, "minX") && hasNonNull(r, "minY") && hasNonNull(r, "minZ")
                            && hasNonNull(r, "maxX") && hasNonNull(r, "maxY") && hasNonNull(r, "maxZ")) {
                        int minX = r.get("minX").getAsInt();
                        int minY = r.get("minY").getAsInt();
                        int minZ = r.get("minZ").getAsInt();
                        int maxX = r.get("maxX").getAsInt();
                        int maxY = r.get("maxY").getAsInt();
                        int maxZ = r.get("maxZ").getAsInt();
                        int buffer = hasNonNull(r, "buffer") ? r.get("buffer").getAsInt() : DEFAULT_BUILDING_BUFFER;
                        chosen = new ProtectedRegion(
                                id, name, world,
                                Math.min(minX, maxX), Math.min(minY, maxY), Math.min(minZ, maxZ),
                                Math.max(minX, maxX), Math.max(minY, maxY), Math.max(minZ, maxZ),
                                Math.max(0, buffer),
                                Instant.now().toString()
                        );
                    }
                }
            }
        } catch (Exception ignored) {
        }
        if (chosen != null) {
            protectedRegions.put(chosen.id(), chosen);
            saveProtectedRegions();
        }
        return chosen;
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
            if (hasNonNull(root, "hideBotArmor")) {
                hideBotArmor = root.get("hideBotArmor").getAsBoolean();
            }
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
        saveProtectedRegions(false);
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
            ProtectedRegion removed = protectedRegions.remove(args[1].trim());
            saveProtectedRegions();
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

    private boolean handleMillShopCommand(CommandSender sender, String[] args) {
        if (!hasPrivilegedSenderAccess(sender, "geminicat.millshop.use")) {
            sender.sendMessage("§c你没有权限使用 /millshop。");
            return true;
        }
        if (args.length == 0 || "list".equalsIgnoreCase(args[0]) || "status".equalsIgnoreCase(args[0])) {
            sender.sendMessage("§6[诺曼商铺补货] §f已登记商铺/工坊建筑: §a" + shopBuildings.size() + " §7(每 60 分钟自动向屋内箱子补货)");
            long now = System.currentTimeMillis();
            for (ShopBuildingRecord rec : shopBuildings.values()) {
                BlueprintSummary bp = findBlueprint(rec.blueprintId());
                String rateDesc = (bp != null && bp.id().equals(rec.blueprintId()) && !bp.shopSummary().isBlank())
                        ? bp.shopSummary()
                        : getShopRateDescription(rec.blueprintId());
                String nextStr;
                if (rec.lastRestockAtMs() <= 0L) {
                    nextStr = "§e等待首次补货";
                } else {
                    long elapsed = Math.max(0L, now - rec.lastRestockAtMs());
                    long remMs = Math.max(0L, SHOP_RESTOCK_INTERVAL_MS - elapsed);
                    long remMin = (remMs + 59_999L) / 60_000L;
                    nextStr = remMs == 0L ? "§a即将补货" : ("§b约 " + remMin + " 分钟后");
                }
                sender.sendMessage("§7 - §e" + rec.id() + " §f(" + rec.name() + ", " + rec.blueprintId() + ") [" + rec.world() + ": "
                        + rec.minX() + "," + rec.minY() + "," + rec.minZ() + " ~ " + rec.maxX() + "," + rec.maxY() + "," + rec.maxZ()
                        + "] | §6" + rateDesc + " §7| 下次补货: " + nextStr);
            }
            return true;
        }

        String sub = args[0].toLowerCase(Locale.ROOT);
        if ("register".equals(sub)) {
            if (args.length < 10) {
                sender.sendMessage("§e用法: /millshop register <id> <blueprintId> <world> <minX> <minY> <minZ> <maxX> <maxY> <maxZ> [name...]");
                return true;
            }
            try {
                String id = args[1].trim();
                String blueprintId = args[2].trim().toLowerCase(Locale.ROOT);
                String world = args[3].trim();
                int x1 = Integer.parseInt(args[4]);
                int y1 = Integer.parseInt(args[5]);
                int z1 = Integer.parseInt(args[6]);
                int x2 = Integer.parseInt(args[7]);
                int y2 = Integer.parseInt(args[8]);
                int z2 = Integer.parseInt(args[9]);
                String name = id;
                if (args.length >= 11) {
                    name = String.join(" ", java.util.Arrays.copyOfRange(args, 10, args.length)).trim();
                }
                ShopBuildingRecord existing = shopBuildings.get(id);
                long lastRestock = existing != null ? existing.lastRestockAtMs() : 0L;
                ShopBuildingRecord rec = new ShopBuildingRecord(
                        id,
                        blueprintId,
                        name,
                        world,
                        Math.min(x1, x2),
                        Math.min(y1, y2),
                        Math.min(z1, z2),
                        Math.max(x1, x2),
                        Math.max(y1, y2),
                        Math.max(z1, z2),
                        lastRestock
                );
                shopBuildings.put(id, rec);
                saveShopBuildings();

                if (hasNormanShopProfile(blueprintId) && lastRestock == 0L) {
                    RestockResult res = tryRestockShopBuilding(rec, System.currentTimeMillis());
                    if (res.ok && res.itemsPlaced > 0) {
                        sender.sendMessage("§6[诺曼商铺补货] §a已登记商铺 §e" + id + " §a并完成首次补货 (" + res.itemsPlaced + " 件物品写入 " + res.containersFound + " 个容器)。");
                    } else {
                        sender.sendMessage("§6[诺曼商铺补货] §a已登记商铺 §e" + id + " §7(待区块加载或箱子就绪后自动首次补货)。");
                    }
                } else {
                    sender.sendMessage("§6[诺曼商铺补货] §a已更新商铺 §e" + id + "§7。");
                }
            } catch (NumberFormatException ex) {
                sender.sendMessage("§c坐标参数必须是整数。");
            }
            return true;
        }

        if ("restock".equals(sub)) {
            long now = System.currentTimeMillis();
            if (args.length >= 2) {
                String id = args[1].trim();
                ShopBuildingRecord rec = shopBuildings.get(id);
                if (rec == null) {
                    sender.sendMessage("§c未找到已登记商铺: " + id);
                    return true;
                }
                RestockResult res = tryRestockShopBuilding(rec, now);
                if (res.ok) {
                    sender.sendMessage("§6[诺曼商铺补货] §a已为 §e" + rec.name() + " §a补货 §e" + res.itemsPlaced + " §a件物品 (容器 " + res.containersFound + " 个)。");
                } else {
                    sender.sendMessage("§6[诺曼商铺补货] §e未能为 " + rec.name() + " 补货: " + res.reason);
                }
                return true;
            }
            int okCount = 0;
            int totalItems = 0;
            for (ShopBuildingRecord rec : new ArrayList<>(shopBuildings.values())) {
                RestockResult res = tryRestockShopBuilding(rec, now);
                if (res.ok) {
                    okCount++;
                    totalItems += res.itemsPlaced;
                }
            }
            sender.sendMessage("§6[诺曼商铺补货] §a已完成全部商铺手动补货: §e" + okCount + "/" + shopBuildings.size() + " §a座建筑，共补充 §e" + totalItems + " §a件物品。");
            return true;
        }

        if ("remove".equals(sub) && args.length >= 2) {
            ShopBuildingRecord removed = shopBuildings.remove(args[1].trim());
            saveShopBuildings();
            sender.sendMessage(removed != null
                    ? "§6[诺曼商铺补货] §a已移除商铺记录 " + args[1]
                    : "§6[诺曼商铺补货] §c未找到商铺记录 " + args[1]);
            return true;
        }

        sender.sendMessage("§e用法: /millshop <list|status|register|restock|remove>");
        return true;
    }

    private void tickShopRestocks() {
        if (shopBuildings.isEmpty()) {
            return;
        }
        long now = System.currentTimeMillis();
        boolean anyUpdated = false;
        for (ShopBuildingRecord rec : new ArrayList<>(shopBuildings.values())) {
            if (rec.lastRestockAtMs() == 0L || (now - rec.lastRestockAtMs()) >= SHOP_RESTOCK_INTERVAL_MS) {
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
        if (rec == null || !hasNormanShopProfile(rec.blueprintId())) {
            return new RestockResult(false, 0, 0, "no_shop_profile");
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

        List<ItemStack> goods = generateShopRestockItems(rec.blueprintId());
        if (goods.isEmpty()) {
            return new RestockResult(false, containers.size(), 0, "no_goods_generated");
        }

        int placedCount = 0;
        int rrIndex = 0;
        for (ItemStack stack : goods) {
            if (stack == null || stack.getType() == Material.AIR || stack.getAmount() <= 0) {
                continue;
            }
            int added = insertStackSafelyAcrossContainers(containers, stack.clone(), rrIndex);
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
            getLogger().info("[MillShop] Restocked " + rec.id() + " (" + rec.blueprintId() + "): +" + placedCount + " items across " + containers.size() + " container(s).");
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

    private static int insertStackSafelyAcrossContainers(List<Inventory> containers, ItemStack stack, int startIndex) {
        int remaining = stack.getAmount();
        int maxStack = Math.max(1, stack.getMaxStackSize());
        int totalInserted = 0;
        int n = containers.size();

        // 1) Merge into existing similar partial stacks without consuming empty slots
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

        // 2) Place remaining into empty slots ONLY in chests that currently have >= 2 empty slots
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

    private static boolean hasNormanShopProfile(String blueprintId) {
        if (blueprintId == null || blueprintId.isBlank()) {
            return false;
        }
        return switch (blueprintId.trim().toLowerCase(Locale.ROOT)) {
            case "norman_forge", "norman_armoury",
                    "norman_bakery", "norman_tavern", "norman_cattlefarm", "norman_pigfarm",
                    "norman_orchard", "norman_farm", "norman_inn", "norman_guesthouse",
                    "norman_manor", "norman_carpenter", "norman_lumberman",
                    "norman_glassblower", "norman_weaver", "norman_guardhouse",
                    "byzantine_taverna" -> true;
            default -> false;
        };
    }

    private static String getShopRateDescription(String blueprintId) {
        if (blueprintId == null) {
            return "";
        }
        return switch (blueprintId.trim().toLowerCase(Locale.ROOT)) {
            case "norman_forge" -> "工具类 1-2个/小时 (千年村庄诺曼精锻斧/镐/铲/锄)";
            case "norman_armoury" -> "装备类 1-2个/小时 (千年村庄诺曼骑士阔剑/3D锁甲套装)";
            case "norman_bakery" -> "食物类 6-10个/小时 (诺曼烘烤面包)";
            case "norman_tavern" -> "食物类 6-10个/小时 (鲜酿苹果酒/卡尔瓦多斯)";
            case "norman_cattlefarm" -> "食物类 6-10个/小时 (诺曼慢炖牛肚/牛排)";
            case "norman_pigfarm" -> "食物类 6-10个/小时 (诺曼传统煎血肠/猪排)";
            case "norman_orchard" -> "食物类 6-10个/小时 (鲜酿苹果酒/苹果)";
            case "norman_farm" -> "食物类 6-10个/小时 (面包/烤马铃薯/胡萝卜)";
            case "norman_inn", "norman_guesthouse" -> "食物类 6-10个/小时 (慢炖牛肚/煎血肠/苹果酒)";
            case "norman_manor" -> "装饰方块类 64个/小时 (木筋墙/茅草/夯土墙)";
            case "norman_carpenter" -> "装饰方块类 64个/小时 (诺曼木筋墙/橡木板)";
            case "norman_lumberman" -> "装饰方块类 64个/小时 (橡木/白桦/云杉原木)";
            case "norman_glassblower" -> "装饰方块类 64个/小时 (彩绘玻璃/玻璃)";
            case "norman_weaver" -> "装饰方块类 64个/小时 (彩色地毯/羊毛)";
            case "norman_guardhouse" -> "装饰方块类 64个/小时 (石砖/圆石)";
            case "byzantine_taverna" -> "食物类 6-10个/小时 (拜占庭烤肉/菲达奶酪/皇室葡萄酒)";
            default -> "";
        };
    }

    private List<ItemStack> generateShopRestockItems(String blueprintId) {
        List<ItemStack> items = new ArrayList<>();
        if (blueprintId == null) {
            return items;
        }
        ThreadLocalRandom rnd = ThreadLocalRandom.current();
        String id = blueprintId.trim().toLowerCase(Locale.ROOT);

        switch (id) {
            // 工具类 (1-2 个/小时)
            case "norman_forge" -> {
                int count = rnd.nextInt(1, 3);
                for (int i = 0; i < count; i++) {
                    items.add(createNormanToolItem(rnd.nextInt(4)));
                }
            }
            case "norman_armoury" -> {
                int count = rnd.nextInt(1, 3);
                for (int i = 0; i < count; i++) {
                    items.add(createNormanArmouryItem(rnd.nextInt(5)));
                }
            }

            // 食物类 (6-10 个/小时)
            case "norman_bakery" -> {
                int count = rnd.nextInt(6, 11);
                items.add(createNamedItem(Material.BREAD, count, "§6🥖 诺曼石炉烘烤面包", List.of("§7诺曼面包房石炉现烤香麦面包", "§8每小时商铺补货产出")));
            }
            case "norman_tavern" -> {
                int total = rnd.nextInt(6, 11);
                int[] parts = splitCountAcross(total, 2, rnd);
                addMillFoodOrFallback(items, "cider", Material.APPLE, parts[0]);
                addMillFoodOrFallback(items, "calva", Material.HONEY_BOTTLE, parts[1]);
            }
            case "norman_cattlefarm" -> {
                int total = rnd.nextInt(6, 11);
                int[] parts = splitCountAcross(total, 2, rnd);
                addMillFoodOrFallback(items, "tripes", Material.COOKED_BEEF, parts[0]);
                if (parts[1] > 0) {
                    items.add(new ItemStack(Material.COOKED_BEEF, parts[1]));
                }
            }
            case "norman_pigfarm" -> {
                int total = rnd.nextInt(6, 11);
                int[] parts = splitCountAcross(total, 2, rnd);
                addMillFoodOrFallback(items, "boudin", Material.COOKED_PORKCHOP, parts[0]);
                if (parts[1] > 0) {
                    items.add(new ItemStack(Material.COOKED_PORKCHOP, parts[1]));
                }
            }
            case "norman_orchard" -> {
                int total = rnd.nextInt(6, 11);
                int[] parts = splitCountAcross(total, 2, rnd);
                addMillFoodOrFallback(items, "cider", Material.APPLE, parts[0]);
                if (parts[1] > 0) {
                    items.add(new ItemStack(Material.APPLE, parts[1]));
                }
            }
            case "norman_farm" -> {
                int total = rnd.nextInt(6, 11);
                int[] parts = splitCountAcross(total, 3, rnd);
                if (parts[0] > 0) items.add(new ItemStack(Material.BREAD, parts[0]));
                if (parts[1] > 0) items.add(new ItemStack(Material.BAKED_POTATO, parts[1]));
                if (parts[2] > 0) items.add(new ItemStack(Material.CARROT, parts[2]));
            }
            case "norman_inn", "norman_guesthouse" -> {
                int total = rnd.nextInt(6, 11);
                int[] parts = splitCountAcross(total, 4, rnd);
                addMillFoodOrFallback(items, "tripes", Material.COOKED_BEEF, parts[0]);
                addMillFoodOrFallback(items, "boudin", Material.COOKED_PORKCHOP, parts[1]);
                addMillFoodOrFallback(items, "cider", Material.APPLE, parts[2]);
                if (parts[3] > 0) items.add(new ItemStack(Material.BREAD, parts[3]));
            }

            // 装饰方块类 (64 个/小时)
            case "norman_manor" -> {
                String[] candidates = {"timber_frame_plain", "timber_frame_cross", "thatch", "dirt_wall"};
                addMillBlockOrFallback(items, candidates[rnd.nextInt(candidates.length)], Material.OAK_PLANKS, 64);
            }
            case "norman_carpenter" -> {
                int pick = rnd.nextInt(3);
                if (pick == 0) {
                    addMillBlockOrFallback(items, "timber_frame_cross", Material.STRIPPED_OAK_WOOD, 64);
                } else if (pick == 1) {
                    addMillBlockOrFallback(items, "timber_frame_plain", Material.WHITE_TERRACOTTA, 64);
                } else {
                    items.add(new ItemStack(Material.OAK_PLANKS, 64));
                }
            }
            case "norman_lumberman" -> {
                Material[] logs = {Material.OAK_LOG, Material.BIRCH_LOG, Material.SPRUCE_LOG};
                items.add(new ItemStack(logs[rnd.nextInt(logs.length)], 64));
            }
            case "norman_glassblower" -> {
                Material[] glasses = {
                        Material.WHITE_STAINED_GLASS,
                        Material.YELLOW_STAINED_GLASS,
                        Material.RED_STAINED_GLASS,
                        Material.BLUE_STAINED_GLASS,
                        Material.GLASS
                };
                items.add(new ItemStack(glasses[rnd.nextInt(glasses.length)], 64));
            }
            case "norman_weaver" -> {
                Material[] textiles = {Material.RED_CARPET, Material.WHITE_CARPET, Material.YELLOW_CARPET, Material.WHITE_WOOL};
                items.add(new ItemStack(textiles[rnd.nextInt(textiles.length)], 64));
            }
            case "norman_guardhouse" -> {
                items.add(new ItemStack(rnd.nextBoolean() ? Material.STONE_BRICKS : Material.COBBLESTONE, 64));
            }
            case "byzantine_taverna" -> {
                int total = rnd.nextInt(6, 11);
                int[] parts = splitCountAcross(total, 3, rnd);
                addMillFoodOrFallback(items, "souvlaki", Material.COOKED_BEEF, parts[0]);
                addMillFoodOrFallback(items, "feta", Material.BREAD, parts[1]);
                addMillFoodOrFallback(items, "winefancy", Material.HONEY_BOTTLE, parts[2]);
            }
            default -> {
            }
        }
        return items;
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

    private ItemStack createNormanToolItem(int kind) {
        String gearId = switch (kind) {
            case 0 -> "norman_axe";
            case 1 -> "norman_pickaxe";
            case 2 -> "norman_shovel";
            default -> "norman_hoe";
        };
        MillGearDef def = millGearById.get(gearId);
        if (def != null) {
            return createMillGearItem(def, 1);
        }
        return createNamedItem(Material.IRON_AXE, 1, "§b⚒ 诺曼精锻战斧", List.of("§7诺曼铁匠工坊出品"));
    }

    private ItemStack createNormanArmouryItem(int kind) {
        String gearId = switch (kind) {
            case 0 -> "norman_sword";
            case 1 -> "norman_helmet";
            case 2 -> "norman_chestplate";
            case 3 -> "norman_leggings";
            default -> "norman_boots";
        };
        MillGearDef def = millGearById.get(gearId);
        if (def != null) {
            return createMillGearItem(def, 1);
        }
        return createNamedItem(Material.IRON_SWORD, 1, "§b⚔ 诺曼骑士阔剑", List.of("§7诺曼军械盔甲铺锻造"));
    }

    private void loadShopBuildings() {
        shopBuildings.clear();
        if (shopBuildingsFile == null || !shopBuildingsFile.exists()) {
            saveShopBuildings();
            return;
        }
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
                        String id = hasNonNull(o, "id") ? o.get("id").getAsString() : "";
                        String blueprintId = hasNonNull(o, "blueprintId") ? o.get("blueprintId").getAsString() : "";
                        if (id.isBlank() || blueprintId.isBlank()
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
                        long lastRestockAtMs = hasNonNull(o, "lastRestockAtMs") ? o.get("lastRestockAtMs").getAsLong() : 0L;
                        shopBuildings.put(id, new ShopBuildingRecord(id, blueprintId, name, world, minX, minY, minZ, maxX, maxY, maxZ, lastRestockAtMs));
                    } catch (Exception entryEx) {
                        getLogger().warning("Skipping malformed shop building entry: " + entryEx.getMessage());
                    }
                }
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
        if (args.length < 2) {
            sender.sendMessage("§e用法: /millfood <player> <foodId|random> [count]");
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
        if (millFoods.isEmpty()) {
            sender.sendMessage("§c千年美食目录未加载。");
            return true;
        }
        String foodArg = args[1].trim().toLowerCase(Locale.ROOT);
        MillFoodDef def;
        if ("random".equals(foodArg)) {
            def = millFoods.get(ThreadLocalRandom.current().nextInt(millFoods.size()));
        } else {
            def = millFoodsById.get(foodArg);
        }
        if (def == null) {
            sender.sendMessage("§c未知千年美食 ID: " + args[1]);
            return true;
        }
        int count = 1;
        if (args.length >= 3) {
            try {
                count = Math.max(1, Math.min(64, Integer.parseInt(args[2].trim())));
            } catch (NumberFormatException ex) {
                sender.sendMessage("§c数量必须是 1~64 的整数。");
                return true;
            }
        }
        if (def.maxUses > 1 && count > 1) {
            for (int i = 0; i < count; i++) {
                giveItemOrDrop(target, createMillFoodItem(def, 1));
            }
        } else {
            giveItemOrDrop(target, createMillFoodItem(def, count));
        }
        sender.sendMessage("§6[千年美食] §a已发放 §e" + def.zhName + " §7x" + count + " §a给 " + target.getName() + "。");
        return true;
    }

    private boolean handleMillGearCommand(CommandSender sender, String[] args) {
        if (!hasPrivilegedSenderAccess(sender, "geminicat.millgear.use")) {
            sender.sendMessage("§c你没有权限使用 /millgear。");
            return true;
        }
        if (args.length < 2) {
            sender.sendMessage("§e用法: /millgear <player> <gearId|culture|armorSet|random> [count]");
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
        if (millGear.isEmpty()) {
            sender.sendMessage("§c千年装备目录未加载。");
            return true;
        }
        String gearArg = args[1].trim().toLowerCase(Locale.ROOT);
        int count = 1;
        if (args.length >= 3) {
            try {
                count = Math.max(1, Math.min(16, Integer.parseInt(args[2].trim())));
            } catch (NumberFormatException ex) {
                sender.sendMessage("§c数量必须是 1~16 的整数。");
                return true;
            }
        }

        if ("random".equals(gearArg)) {
            MillGearDef def = millGear.get(ThreadLocalRandom.current().nextInt(millGear.size()));
            for (int i = 0; i < count; i++) {
                giveItemOrDrop(target, createMillGearItem(def, 1));
            }
            sender.sendMessage("§6[千年装备] §a已发放 §e" + def.zhName + " §7x" + count + " §a给 " + target.getName() + "。");
            return true;
        }

        MillGearDef exact = millGearById.get(gearArg);
        if (exact != null) {
            for (int i = 0; i < count; i++) {
                giveItemOrDrop(target, createMillGearItem(exact, 1));
            }
            sender.sendMessage("§6[千年装备] §a已发放 §e" + exact.zhName + " §7x" + count + " §a给 " + target.getName() + "。");
            return true;
        }

        List<MillGearDef> matched = new ArrayList<>();
        for (MillGearDef g : millGear) {
            if (g.equipmentAsset.equalsIgnoreCase(gearArg) || g.culture.equalsIgnoreCase(gearArg)) {
                matched.add(g);
            }
        }
        if (matched.isEmpty()) {
            sender.sendMessage("§c未知千年装备/文明/套装 ID: " + args[1]);
            return true;
        }
        for (MillGearDef g : matched) {
            for (int i = 0; i < count; i++) {
                giveItemOrDrop(target, createMillGearItem(g, 1));
            }
        }
        sender.sendMessage("§6[千年装备] §a已发放 §e" + gearArg + " §a系列共 §e" + matched.size() + " §a件装备给 " + target.getName() + "。");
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
                    "§c⚠ 单次使用 · 用完即刻消散 · 永久无法再次获得"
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
        Location anchor = new Location(clicked.getWorld(), clicked.getX(), clicked.getY() + 1.0, clicked.getZ());
        String lookDir = yawToCardinal(player.getLocation().getYaw());
        String doorFacing = oppositeCardinal(lookDir);

        PreviewState existing = activePreviews.get(player.getUniqueId());
        long now = System.currentTimeMillis();
        if (existing != null
                && NOTRE_DAME_ID.equals(existing.blueprintId())
                && (now - existing.timestampMs()) <= CONFIRM_WINDOW_MS
                && existing.anchor().getWorld() != null
                && existing.anchor().getWorld().equals(anchor.getWorld())
                && existing.anchor().distanceSquared(anchor) <= 9.0) {
            notreDameConfirmPending = true;
            clearPreview(player.getUniqueId());
            player.sendActionBar("§d✦ 正在激活巴黎圣母院奇观权杖，通知猫猫开工...");
            sendBuildMarvelAction(player, existing.anchor(), existing.lookDir(), existing.doorFacing());
            return;
        }

        startMarvelPreview(player, anchor, lookDir, doorFacing);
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

        PreviewState state = new PreviewState(NOTRE_DAME_ID, null, null, anchor, lookDir, doorFacing, System.currentTimeMillis(), runnable, holograms);
        activePreviews.put(player.getUniqueId(), state);
        String query = "blueprintId=" + URLEncoder.encode(NOTRE_DAME_ID, StandardCharsets.UTF_8)
                + "&facing=" + URLEncoder.encode(doorFacing, StandardCharsets.UTF_8)
                + "&level=0&maxBlocks=" + MAX_MARVEL_HOLOGRAM_BLOCKS;
        fetchAndSpawnHologram(player, state, anchor.getWorld(), box[0], box[2], box[4], query, MARVEL_HOLOGRAM_GLOW);

        player.playSound(player.getLocation(), Sound.BLOCK_BELL_USE, 0.9f, 1.15f);
        player.sendActionBar("§d✦ 全息预览 [诺曼奇观·巴黎圣母院] (48x53x112, 正门朝向 " + doorFacing + ") — 12秒内再右键确认将永久消耗权杖");
        player.sendMessage("§d[奇观权杖] §e已开启全息预览「诺曼奇观·巴黎圣母院」§7(锚点 " + box[0] + "," + box[2] + "," + box[4]
                + ", 占用 X:" + box[0] + "~" + box[1] + " Y:" + box[2] + "~" + box[3] + " Z:" + box[4] + "~" + box[5]
                + ", 双钟楼正门朝向 " + doorFacing + ")。§c⚠ 12秒内再次右键地面确认开工，权杖将永久消散！");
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

    private void sendBuildMarvelAction(Player player, Location clickedAbove, String lookDir, String doorFacing) {
        int[] box = computeBoundingBox(clickedAbove, NOTRE_DAME_SUMMARY, lookDir, doorFacing);
        String worldName = clickedAbove.getWorld() != null ? clickedAbove.getWorld().getName() : "world";

        JsonObject payload = new JsonObject();
        payload.addProperty("action", "build_marvel");
        payload.addProperty("blueprintId", NOTRE_DAME_ID);
        payload.addProperty("marvelWandAuthorized", true);
        payload.addProperty("player", player.getName());
        payload.addProperty("world", worldName);

        JsonObject anchorObj = new JsonObject();
        anchorObj.addProperty("x", box[0]);
        anchorObj.addProperty("y", box[2]);
        anchorObj.addProperty("z", box[4]);
        payload.add("anchor", anchorObj);

        JsonObject clickedObj = new JsonObject();
        clickedObj.addProperty("x", clickedAbove.getBlockX());
        clickedObj.addProperty("y", clickedAbove.getBlockY());
        clickedObj.addProperty("z", clickedAbove.getBlockZ());
        payload.add("clickedPos", clickedObj);

        JsonObject boxObj = new JsonObject();
        boxObj.addProperty("minX", box[0]);
        boxObj.addProperty("maxX", box[1]);
        boxObj.addProperty("minY", box[2]);
        boxObj.addProperty("maxY", box[3]);
        boxObj.addProperty("minZ", box[4]);
        boxObj.addProperty("maxZ", box[5]);
        payload.add("box", boxObj);

        payload.addProperty("facing", doorFacing);
        payload.addProperty("lookDir", lookDir);

        ProtectedRegion fallbackRegion = new ProtectedRegion(
                NOTRE_DAME_ID + "@" + box[0] + "," + box[2] + "," + box[4],
                NOTRE_DAME_SUMMARY.name(),
                worldName,
                box[0], box[2], box[4],
                box[1], box[3], box[5],
                MARVEL_BUILDING_BUFFER,
                Instant.now().toString()
        );

        HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(botBaseUrl + "/wand/action"))
                .timeout(Duration.ofSeconds(6))
                .header("Content-Type", "application/json; charset=utf-8")
                .POST(HttpRequest.BodyPublishers.ofString(gson.toJson(payload), StandardCharsets.UTF_8))
                .build();

        httpClient.sendAsync(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8))
                .whenComplete((resp, err) -> {
                    notreDameConfirmPending = false;
                    if (!isEnabled()) {
                        return;
                    }
                    Bukkit.getScheduler().runTask(this, () -> {
                        if (!isEnabled()) {
                            return;
                        }
                        if (err != null || resp == null) {
                        if (player.isOnline()) {
                            player.sendMessage("§c[奇观权杖] 无法连接猫猫 Bot (" + botBaseUrl + ")，请确认 Bot 在线后再试（权杖未消耗）。");
                        }
                        return;
                    }
                    String message = extractMessage(resp.body(), resp.statusCode());
                    if (resp.statusCode() >= 200 && resp.statusCode() < 300) {
                        synchronized (this) {
                            notreDameWandConsumed = true;
                            notreDameBuiltAt = Instant.now().toString();
                            notreDameAnchor = box[0] + "," + box[2] + "," + box[4];
                            saveMilestones();
                        }
                        ProtectedRegion registered = tryRegisterRegionFromBotResponse(resp.body(), fallbackRegion, worldName);
                        if (player.isOnline()) {
                            removeAllNotreDameWands(player);
                            player.playSound(player.getLocation(), Sound.UI_TOAST_CHALLENGE_COMPLETE, 1.0f, 1.0f);
                            player.playSound(player.getLocation(), Sound.BLOCK_BELL_USE, 1.0f, 1.0f);
                            player.sendTitle("§6✦ 巴黎圣母院 · 奇观奠基 ✦", "§f唯一权杖已化作圣光消散", 10, 70, 20);
                            String bufText = registered != null ? (" §7(防爆保护 +" + registered.buffer() + " 格已激活)") : "";
                            player.sendMessage("§d[奇观权杖] §a" + message + bufText);
                        }
                    } else {
                        if (player.isOnline()) {
                            player.sendMessage("§c[奇观权杖] 启动巴黎圣母院建造失败: " + message + "（权杖未消耗）");
                        }
                    }
                    });
                });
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
        obj.addProperty("notreDameWandConsumed", notreDameWandConsumed);
        obj.addProperty("notreDameBuiltAt", notreDameBuiltAt != null ? notreDameBuiltAt : "");
        obj.addProperty("notreDameAnchor", notreDameAnchor != null ? notreDameAnchor : "");
        obj.addProperty("notreDamePendingGrant", notreDamePendingGrant);
        writeJsonFileAtomically(milestonesFile, gson.toJson(obj), "milestones.json", forceSync);
    }
}
