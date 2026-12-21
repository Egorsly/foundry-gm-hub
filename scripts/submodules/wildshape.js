// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "wildshape"  v2.1.1
//  Дикая форма друида (PHB 2014) для Foundry VTT v14 / dnd5e 6.1.x
//
//  ЧТО ДЕЛАЕТ:
//   • Собирает каталог доступных форм из компендиумов и папки мира,
//     фильтрует по уровню друида, CR и способу передвижения
//     (плавание с 4-го, полёт с 8-го; Круг Луны — CR = уровень/3).
//   • Превращает игрока НАТИВНЫМ dnd5e-механизмом
//     Actor#transformInto (пресет «Дикая форма»): у зверя реальные
//     HP/КД/скорости/чувства/атаки, ментальные характеристики,
//     спасброски и навыки друида сохраняются (merge).
//   • Возвращает облик через Actor#revertOriginalForm.
//   • Следит за HP зверя: 0 HP → автоматический возврат, остаток
//     урона переносится на HP друида (правило PHB).
//
//  ПОЧЕМУ ЧЕРЕЗ ХАБ, А НЕ НАПРЯМУЮ ИЗ МАКРОСА:
//   transformInto СОЗДАЁТ нового актора в мире, а revertOriginalForm
//   его УДАЛЯЕТ. Прав ACTOR_CREATE/ACTOR_DELETE у игрока нет и давать
//   их не надо. Поэтому вся тяжёлая часть — gm-методы, ядро само
//   отроутит вызов игрока через executeAsGM. Игрок при этом получает
//   владение новым актором — лист зверя открывается и работает у него
//   как свой.
//
//  СОВМЕСТИМОСТЬ dnd5e:
//   4.0–4.3  transformInto(target, { keepMental: true, ... })
//   4.4+     transformInto(target, TransformationSetting)
//   Определяется в рантайме (см. transformSettings) — код работает
//   на обеих ветках, порядок попыток логируется.
//
//  НАСТРОЙКИ:
//   Своей строки в панели модулей у подмодуля НЕТ. Он отдаёт ядру три
//   экрана (GMHub.registerConfig), которые открываются из общего окна
//   GM Hub: «Библиотеки форм», «Разрешённые существа», «Правила и
//   поведение». Из консоли — .configure("libraries" | "creatures").
//
//  API:
//    const W = game.modules.get("gm-hub").api.mod("wildshape");
//
//    await W.rules(actorUuid);                  // { level, moon, maxCR, ... }
//    await W.catalog(actorUuid, { all: false }) // [{ uuid, name, cr, allowed, reason, ... }]
//    await W.state(uuidTokenOrActor);           // { transformed, form, ... }
//    await W.transform({ druidUuid, formUuid, tokenUuid, userId, keepFeats });
//    await W.revert({ uuid, overflow, userId });
//    W.diagnose();  W.crSample();   // разбор проблем с настройками и CR
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const MODULE_ID = "gm-hub";
const SCOPE     = MODULE_ID;
const KEY       = "wildshape";
const VERSION   = "2.1.1";

const LOG  = (...a) => console.log(`gm-hub/wildshape |`, ...a);
const WARN = (...a) => console.warn(`gm-hub/wildshape |`, ...a);
const ERR  = (...a) => console.error(`gm-hub/wildshape |`, ...a);

// ─── Настройки мира ───────────────────────────────────────
// Все настройки — scope: "world" и config: false: в панели модулей их
// нет, всё редактируется через общее окно GM Hub → «Дикая форма».
// Библиотеки лежат слотами wildshape.pack1 … pack10.
const MAX_SLOTS = 10;
const slotKey = (i) => `${KEY}.pack${i}`;

const S = {
  packs:         `${KEY}.packs`,          // ЛЕГАСИ: строка id через запятую
  allowed:       `${KEY}.allowed`,        // белый список uuid существ
  restrict:      `${KEY}.restrict`,       // чем ограничивать: rules | whitelist | both
  moonFormula:   `${KEY}.moonFormula`,    // формула макс. CR для Круга Луны
  maxCROverride: `${KEY}.maxCROverride`,  // ручной потолок CR (0 — не трогать)
  blockUnknownCR:`${KEY}.blockUnknownCR`, // блокировать формы с нечитаемым CR
  folder:        `${KEY}.folder`,
  autoRevert:    `${KEY}.autoRevertAtZero`,
  carryOver:     `${KEY}.carryOverflow`,
  enforceUses:   `${KEY}.enforceUses`,
  moonElem:      `${KEY}.moonElementals`,
  renameTokens:  `${KEY}.renameTokens`,
};

const RESTRICT_CHOICES = {
  both:      "Правила + список ГМа (по умолчанию)",
  rules:     "Только правила (CR, плавание, полёт)",
  whitelist: "Только список, отмеченный ГМом",
};

const MOON_FORMULA_CHOICES = {
  raw:   "PHB 2014: макс(1, уровень ÷ 3)",
  half:  "Домашнее: уровень ÷ 2",
  level: "Домашнее: CR = уровень друида",
};

// Списки для выпадающих настроек: наполняются на setup, когда
// game.packs и game.folders уже есть. Объекты отдаются в форму по
// ссылке, поэтому окно всегда показывает актуальное содержимое мира.
const PACK_CHOICES_MORE = { "": "— не добавлять —" };
const FOLDER_CHOICES    = { "": "— не использовать —" };

const setting = (key, fallback) => {
  try { return game.settings.get(MODULE_ID, key); }
  catch { return fallback; }
};

// Выбранные библиотеки по порядку слотов. Пусто — искать везде.
function selectedPackIds() {
  const out = [];
  for (let i = 1; i <= MAX_SLOTS; i++) {
    const v = String(setting(slotKey(i), "") ?? "").trim();
    if (v && !out.includes(v)) out.push(v);
  }
  if (out.length) return out;
  // мир, настроенный до слотов: строка id через запятую
  return String(setting(S.packs, "") ?? "").split(/[,;\s]+/).filter(Boolean);
}

// Белый список существ, отмеченных ГМом.
function allowedUuids() {
  const raw = setting(S.allowed, []);
  if (Array.isArray(raw)) return raw.filter(Boolean);
  if (typeof raw === "string") return raw.split(/[\s,]+/).filter(Boolean);
  if (raw && typeof raw === "object") return Object.values(raw).filter(v => typeof v === "string");
  return [];
}

const restrictMode = () => {
  const v = String(setting(S.restrict, "both"));
  return RESTRICT_CHOICES[v] ? v : "both";
};

Hooks.once("init", () => {
  const reg = (key, type, def) =>
    game.settings.register(MODULE_ID, key, { scope: "world", config: false, type, default: def });

  for (let i = 1; i <= MAX_SLOTS; i++) reg(slotKey(i), String, "");
  reg(S.packs, String, "");
  reg(S.allowed, Array, []);
  reg(S.restrict, String, "both");
  reg(S.moonFormula, String, "raw");
  reg(S.maxCROverride, Number, 0);
  reg(S.blockUnknownCR, Boolean, false);
  reg(S.folder, String, "");
  reg(S.autoRevert, Boolean, true);
  reg(S.carryOver, Boolean, true);
  reg(S.enforceUses, Boolean, false);
  reg(S.moonElem, Boolean, true);
  reg(S.renameTokens, Boolean, true);

  LOG(`init, версия ${VERSION}`);
});

// На setup компендиумы и папки мира уже созданы — наполняем списки выбора.
Hooks.once("setup", () => {
  try {
    for (const p of game.packs ?? []) {
      if (p.documentName !== "Actor") continue;
      PACK_CHOICES_MORE[p.collection] = `${p.metadata?.label ?? p.collection}  [${p.collection}]`;
    }
    for (const f of game.folders ?? []) {
      if (f.type !== "Actor") continue;
      FOLDER_CHOICES[f.name] = f.name;
    }
    const cur = setting(S.folder, "");
    if (cur && !FOLDER_CHOICES[cur]) FOLDER_CHOICES[cur] = `${cur} (папки нет в мире)`;

    LOG(`списки настроек: компендиумов ${Object.keys(PACK_CHOICES_MORE).length - 1}, ` +
        `папок акторов ${Object.keys(FOLDER_CHOICES).length - 1}.`);
  } catch (e) { ERR("сборка списков настроек:", e); }
});

// Мир, настроенный до слотов: переносим строку «id через запятую» в слоты.
Hooks.once("ready", async () => {
  try {
    if (!game.user.isGM) return;
    const legacy = String(setting(S.packs, "") ?? "").split(/[,;\s]+/).filter(Boolean);
    if (!legacy.length) return;
    for (let i = 1; i <= MAX_SLOTS; i++) if (setting(slotKey(i), "")) return;  // уже настроено

    const ids = legacy.slice(0, MAX_SLOTS);
    for (let i = 0; i < ids.length; i++) await game.settings.set(MODULE_ID, slotKey(i + 1), ids[i]);
    await game.settings.set(MODULE_ID, S.packs, "");
    LOG(`перенёс старую настройку библиотек в слоты: ${ids.join(", ")}`);
  } catch (e) { ERR("перенос старой настройки библиотек:", e); }
});


// ══════════════════════════════════════════════════════════
//  СПРАВОЧНИКИ И МЕЛКИЕ УТИЛИТЫ
// ══════════════════════════════════════════════════════════

// Типы существ: ключ dnd5e + возможные переводы (Babele меняет
// отображение, но иногда переводят и само поле value).
const BEAST_WORDS     = ["beast", "зверь", "звери", "животное"];
const ELEMENTAL_WORDS = ["elemental", "элементаль", "стихийное существо"];

const SIZE_LABEL = {
  tiny: "Крошечный", sm: "Маленький", med: "Средний",
  lg: "Большой", huge: "Огромный", grg: "Громадный",
};

function crLabel(cr) {
  if (cr === 0) return "0";
  if (cr === 0.125) return "1/8";
  if (cr === 0.25) return "1/4";
  if (cr === 0.5) return "1/2";
  return String(cr);
}

function parseCR(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return raw;
  if (typeof raw === "object") return parseCR(raw.value ?? raw.cr ?? null);
  const s = String(raw).trim();
  if (!s) return null;
  if (s.includes("/")) {
    const [a, b] = s.split("/").map(Number);
    return (Number.isFinite(a) && Number.isFinite(b) && b) ? a / b : null;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function typeWordOf(entry) {
  const t = foundry.utils.getProperty(entry, "system.details.type") ?? {};
  const raw = (typeof t === "string" ? t : (t.value ?? t.custom ?? "")) || "";
  return String(raw).toLowerCase().trim();
}

const isBeast     = (w) => BEAST_WORDS.some(x => w.includes(x));
const isElemental = (w) => ELEMENTAL_WORDS.some(x => w.includes(x));

// Токен/актор по любому uuid: Token, TokenDocument, Actor.
async function resolveAny(uuid) {
  if (!uuid) return { actor: null, token: null };
  const doc = await foundry.utils.fromUuid(uuid);
  if (!doc) return { actor: null, token: null };
  if (doc instanceof Actor) {
    return { actor: doc, token: doc.getActiveTokens?.()[0]?.document ?? null };
  }
  const td = doc.document ?? doc;               // Token → TokenDocument
  return { actor: td.actor ?? null, token: td };
}

// ══════════════════════════════════════════════════════════
//  ПРАВИЛА: уровень друида, круг, лимиты
// ══════════════════════════════════════════════════════════

function druidClassOf(actor) {
  const classes = actor?.itemTypes?.class ?? [];
  return classes.find(i => i.system?.identifier === "druid")
      ?? classes.find(i => /друид|druid/i.test(i.name))
      ?? null;
}

function isMoonCircle(actor, cls) {
  const subs = actor?.itemTypes?.subclass ?? [];
  const sub = subs.find(i => /лун|moon/i.test(i.name));
  if (!sub) return false;
  // если подкласс явно привязан к другому классу — не считаем
  const ident = sub.system?.classIdentifier;
  if (ident && cls?.system?.identifier && ident !== cls.system.identifier) return false;
  return true;
}

function wildShapeItemOf(actor) {
  return (actor?.items ?? []).find(i =>
    /дик(ий|ая) (облик|форма)|wild shape/i.test(i.name)) ?? null;
}

function usesOf(item) {
  if (!item) return null;
  const u = item.system?.uses ?? {};
  const max = Number(u.max ?? 0) || 0;
  if (!max) return null;
  const spent = Number(u.spent ?? NaN);
  const value = Number.isFinite(spent) ? (max - spent) : Number(u.value ?? max);
  return { value: Math.max(0, value), max, hasSpent: Number.isFinite(spent) };
}

function rulesFor(actor) {
  const cls   = druidClassOf(actor);
  const level = Number(cls?.system?.levels ?? 0) || 0;
  const moon  = isMoonCircle(actor, cls);
  const ovr   = actor?.getFlag?.(SCOPE, "wildshapeOverride") ?? null;

  let maxCR;
  if (moon) {
    // PHB 2014: со 2-го уровня CR 1, с 6-го — уровень ÷ 3 (вниз).
    // Формулу можно сменить на домашнюю в настройках.
    const f = String(setting(S.moonFormula, "raw"));
    if (f === "level")     maxCR = Math.max(1, level);
    else if (f === "half") maxCR = Math.max(1, Math.floor(level / 2));
    else                   maxCR = Math.max(1, Math.floor(level / 3));
  }
  else if (level >= 8)  maxCR = 1;
  else if (level >= 4)  maxCR = 0.5;
  else                  maxCR = 0.25;

  // Ручной потолок ГМа (0 — не трогать): поднимает или опускает лимит.
  const manual = Number(setting(S.maxCROverride, 0)) || 0;
  if (manual > 0) maxCR = manual;

  const out = {
    ok: level > 0,
    level,
    moon,
    maxCR,
    allowSwim: level >= 4,
    allowFly:  level >= 8,
    allowElemental: moon && level >= 10 && setting(S.moonElem, true),
    className: cls?.name ?? null,
    actorName: actor?.name ?? "",
    uses: usesOf(wildShapeItemOf(actor)),
    enforceUses: setting(S.enforceUses, false),
    moonFormula: String(setting(S.moonFormula, "raw")),
    maxCRManual: Number(setting(S.maxCROverride, 0)) || 0,
    restrict: restrictMode(),
  };
  if (ovr && typeof ovr === "object") Object.assign(out, ovr, { overridden: true });
  return out;
}

// ══════════════════════════════════════════════════════════
//  КАТАЛОГ ФОРМ
// ══════════════════════════════════════════════════════════

const IDX_FIELDS = [
  "img", "name", "type", "folder",
  "system.details.type.value", "system.details.type.subtype", "system.details.cr",
  "system.attributes.movement.walk", "system.attributes.movement.swim",
  "system.attributes.movement.fly",  "system.attributes.movement.burrow",
  "system.attributes.movement.climb",
  "system.attributes.hp.max", "system.attributes.hp.formula",
  "system.attributes.ac.flat", "system.attributes.ac.value",
  "system.traits.size",
  "prototypeToken.texture.src", "prototypeToken.width", "prototypeToken.height",
];

function packsToScan() {
  const all = game.packs.filter(p => p.documentName === "Actor" && p.visible);
  const wanted = selectedPackIds();
  if (!wanted.length) return all;
  // Порядок — как в слотах: при совпадении имён побеждает библиотека
  // выше (дедупликация в buildCatalog идёт по имени формы).
  const picked = wanted
    .map(id => all.find(p => p.collection === id || p.metadata?.name === id))
    .filter(Boolean);
  if (!picked.length) {
    WARN(`выбранные библиотеки [${wanted.join(", ")}] в этом мире не найдены — беру все видимые.`);
    return all;
  }
  if (picked.length < wanted.length) {
    WARN(`часть выбранных библиотек не найдена: ` +
         `${wanted.filter(id => !picked.some(p => p.collection === id)).join(", ")}`);
  }
  return picked;
}

function entryToForm(entry, uuid, source) {
  const mv   = foundry.utils.getProperty(entry, "system.attributes.movement") ?? {};
  const size = foundry.utils.getProperty(entry, "system.traits.size") ?? "med";
  const cr   = parseCR(foundry.utils.getProperty(entry, "system.details.cr"));
  const word = typeWordOf(entry);
  return {
    uuid,
    source,
    name: entry.name,
    img: foundry.utils.getProperty(entry, "prototypeToken.texture.src") || entry.img || "icons/svg/mystery-man.svg",
    cr,
    crLabel: cr === null ? "?" : crLabel(cr),
    kind: isElemental(word) ? "elemental" : "beast",
    size,
    sizeLabel: SIZE_LABEL[size] ?? size,
    hp: foundry.utils.getProperty(entry, "system.attributes.hp.max") ?? null,
    // В dnd5e 6 итоговая КД может определяться несколькими расчётами.
    ac: foundry.utils.getProperty(entry, "system.attributes.ac.value")
        ?? foundry.utils.getProperty(entry, "system.attributes.ac.flat") ?? null,
    movement: {
      walk:   Number(mv.walk   ?? 0) || 0,
      swim:   Number(mv.swim   ?? 0) || 0,
      fly:    Number(mv.fly    ?? 0) || 0,
      burrow: Number(mv.burrow ?? 0) || 0,
      climb:  Number(mv.climb  ?? 0) || 0,
    },
    width:  foundry.utils.getProperty(entry, "prototypeToken.width")  ?? 1,
    height: foundry.utils.getProperty(entry, "prototypeToken.height") ?? 1,
  };
}

// Проверка формы. Возвращает { allowed, reason }.
//  • allowedSet — белый список ГМа (пустой = не задан);
//  • режим ограничений берётся из настройки restrict.
function checkForm(form, rules, allowedSet = null) {
  const mode = rules?.restrict ?? restrictMode();
  const hasList = !!allowedSet?.size;

  // Список ГМа
  if (hasList && (mode === "whitelist" || mode === "both")) {
    if (!allowedSet.has(form.uuid)) {
      return { allowed: false, reason: "не в списке форм, разрешённых ГМом" };
    }
    if (mode === "whitelist") return { allowed: true, reason: "" };
  }
  if (mode === "whitelist" && !hasList) {
    // список ещё не собран — не запираем игрока наглухо
    return { allowed: true, reason: "" };
  }

  // Правила
  if (form.kind === "elemental") {
    if (!rules.allowElemental) return { allowed: false, reason: "Элементали — только Круг Луны с 10-го уровня" };
    if (form.cr !== null && form.cr > 5) return { allowed: false, reason: `CR ${form.crLabel} — слишком высок` };
    return { allowed: true, reason: "Элементальная дикая форма (2 использования)" };
  }
  if (form.cr === null) {
    // CR не прочитался из статблока. По умолчанию НЕ блокируем: чаще
    // всего это особенность библиотеки, а не намерение ГМа.
    return setting(S.blockUnknownCR, false)
      ? { allowed: false, reason: "в статблоке не удалось прочитать CR" }
      : { allowed: true,  reason: "CR не определён — проверьте вручную" };
  }
  if (form.cr > rules.maxCR)   return { allowed: false, reason: `CR ${form.crLabel} > вашего лимита ${crLabel(rules.maxCR)}` };
  if (form.movement.fly  > 0 && !rules.allowFly)  return { allowed: false, reason: "летающие формы — с 8-го уровня" };
  if (form.movement.swim > 0 && !rules.allowSwim) return { allowed: false, reason: "плавающие формы — с 4-го уровня" };
  return { allowed: true, reason: "" };
}

// Догрузка CR для форм, где индекс компендиума его не отдал.
// Читаем сами документы — их обычно единицы, поэтому дёшево.
async function backfillCR(forms, limit = 60) {
  const holes = forms.filter(f => f.cr === null).slice(0, limit);
  if (!holes.length) return 0;
  let fixed = 0;
  for (const f of holes) {
    try {
      const doc = await foundry.utils.fromUuid(f.uuid);
      const cr = parseCR(foundry.utils.getProperty(doc ?? {}, "system.details.cr"));
      if (cr !== null) { f.cr = cr; f.crLabel = crLabel(cr); fixed++; }
    } catch (e) { /* пропускаем молча — форма останется с «CR не определён» */ }
  }
  if (holes.length) LOG(`CR не было в индексе у ${holes.length} форм, вычитал из статблоков: ${fixed}.`);
  return fixed;
}

// Полиморф использует источники Дикой формы, но предел задаёт цель заклинания.
function polymorphLimit(actor) {
  const d = actor?.system?.details;
  const n = parseCR(actor?.type === "character" ? d?.level : d?.cr ?? d?.level);
  if (!Number.isFinite(n) || n < 0) throw Error("Полиморф · не удалось определить ПО или уровень цели.");
  return n;
}

function validBeast(form, limit) {
  return form.kind === "beast" && Number.isFinite(form.cr) && form.cr >= 0 && form.cr <= limit;
}

async function polymorphCatalog(target) {
  const limit = polymorphLimit(target);
  const { forms } = await GMHub.lib(KEY).catalog(null);
  const byUuid = new Map(forms.filter(f => validBeast(f, limit)).map(f => [f.uuid, f]));
  // Сохраняем доступных игроку зверей мира, даже если они вне папки друида.
  for (const a of game.actors) {
    if (a.type !== "npc" || a.isPolymorphed || !isBeast(typeWordOf(a)) ||
        !a.testUserPermission(game.user, "LIMITED")) continue;
    const form = entryToForm(a, a.uuid, "Акторы мира");
    if (validBeast(form, limit)) byUuid.set(a.uuid, form);
  }
  return { limit:crLabel(limit), forms:[...byUuid.values()].sort((a,b) =>
    a.cr-b.cr || a.name.localeCompare(b.name, "ru")) };
}

async function polymorphBeast(target, uuid) {
  const limit = polymorphLimit(target);
  if (typeof uuid !== "string" || !/^(Actor\.[\w-]+|Compendium\.[\w.-]+)$/.test(uuid))
    throw Error("Полиморф · выберите форму в новом макросе.");
  const a = await foundry.utils.fromUuid(uuid);
  if (!a || a.documentName !== "Actor" || a.type !== "npc" || a.isPolymorphed ||
      !isBeast(typeWordOf(a)) || !validBeast(entryToForm(a,a.uuid,""), limit))
    throw Error("Полиморф · зверь недоступен или его ПО превышает предел цели.");
  return a;
}

async function buildCatalog(actorUuid, opts = {}) {
  const t0 = performance.now();
  const { actor } = await resolveAny(actorUuid);
  const rules = actor ? rulesFor(actor) : {
    ok: false, level: 0, moon: false, maxCR: 0.25, allowSwim: false, allowFly: false, allowElemental: false,
  };

  const wantElemental = rules.allowElemental || !!opts.all;
  const forms = [];
  const seen = new Set();

  // 1) компендиумы
  for (const pack of packsToScan()) {
    let index;
    try { index = await pack.getIndex({ fields: IDX_FIELDS }); }
    catch (e) { WARN(`индекс компендиума ${pack.collection} не прочитан:`, e); continue; }

    for (const entry of index) {
      const word = typeWordOf(entry);
      const beast = isBeast(word);
      const elem  = isElemental(word);
      if (!beast && !(elem && wantElemental)) continue;
      const uuid = entry.uuid ?? `Compendium.${pack.collection}.${entry._id}`;
      const keyName = `${entry.name}`.toLowerCase();
      if (seen.has(keyName)) continue;          // дубли из разных компендиумов
      seen.add(keyName);
      forms.push(entryToForm(entry, uuid, pack.metadata?.label ?? pack.collection));
    }
  }

  // 2) папка мира
  const folderName = String(setting(S.folder, "") ?? "").trim();
  if (folderName) {
    const folder = game.folders.find(f => f.type === "Actor" && f.name === folderName);
    if (folder) {
      const ids = new Set([folder.id, ...(folder.getSubfolders?.(true) ?? []).map(f => f.id)]);
      for (const a of game.actors) {
        if (!ids.has(a.folder?.id)) continue;
        if (!a.testUserPermission?.(game.user, "LIMITED")) continue;
        const word = typeWordOf(a);
        if (!isBeast(word) && !(isElemental(word) && wantElemental)) continue;
        const keyName = `${a.name}`.toLowerCase();
        if (seen.has(keyName)) continue;
        seen.add(keyName);
        forms.push(entryToForm(a.toObject(false), a.uuid, `Папка «${folderName}»`));
      }
    } else {
      LOG(`папка «${folderName}» не найдена — пропускаю (это не ошибка).`);
    }
  }

  await backfillCR(forms);
  const allowedSet = new Set(allowedUuids());
  for (const f of forms) Object.assign(f, checkForm(f, rules, allowedSet));

  forms.sort((a, b) =>
    (a.allowed === b.allowed ? 0 : a.allowed ? -1 : 1) ||
    ((a.cr ?? 99) - (b.cr ?? 99)) ||
    a.name.localeCompare(b.name, "ru"));

  LOG(`каталог собран: ${forms.length} форм (${forms.filter(f => f.allowed).length} доступно) за ${Math.round(performance.now() - t0)} мс`);
  return { rules, forms };
}

// ══════════════════════════════════════════════════════════
//  НАСТРОЙКИ ТРАНСФОРМАЦИИ (dnd5e 4.0–4.3 vs 4.4+)
// ══════════════════════════════════════════════════════════

function transformSettings({ keepFeats = true, keepItems = false } = {}) {
  // Пресет «Дикая форма» по правилам 2014:
  //  keepMental  — Инт/Мдр/Хар друида;
  //  mergeSaves/mergeSkills — владения складываются, берётся лучший бонус;
  //  keepBio/keepClass — биография и класс (уровень виден на листе);
  //  keepFeats — черты класса/расы («вы сохраняете преимущества умений»).
  const legacy = {
    keepBio: true,
    keepClass: true,
    keepMental: true,
    mergeSaves: true,
    mergeSkills: true,
    keepFeats,
    keepItems,
    keepSpells: false,
    keepVision: false,
    keepSelf: false,
    keepEquipmentAE: false,
    keepOriginAE: true,      // концентрация и чужие эффекты на друиде остаются
    transformTokens: true,
  };

  const TS = foundry.utils.getProperty(globalThis, "dnd5e.dataModels.settings.TransformationSetting")
          ?? foundry.utils.getProperty(globalThis, "dnd5e.dataModels.actor.TransformationSetting")
          ?? foundry.utils.getProperty(globalThis, "dnd5e.dataModels.TransformationSetting");

  let modern = null;
  if (TS?._fromDeprecatedConfig) {
    try {
      modern = TS._fromDeprecatedConfig(legacy);
      if (modern && "preset" in modern) modern.updateSource?.({ preset: "wildshape" });
    } catch (e) { WARN("TransformationSetting._fromDeprecatedConfig не отработал:", e); modern = null; }
  }
  return { modern, legacy, hasModern: !!modern };
}

// Найти актора, созданного transformInto для этого друида.
function findPolymorphOf(druid) {
  return game.actors.filter(a =>
    a.getFlag("dnd5e", "originalActor") === druid.id &&
    a.getFlag("dnd5e", "isPolymorphed"));
}

async function doTransform(druid, form, settings) {
  const before = new Set(findPolymorphOf(druid).map(a => a.id));
  const attempts = [];
  if (settings.hasModern) attempts.push(["TransformationSetting (dnd5e 4.4+)", settings.modern]);
  attempts.push(["плоские опции (dnd5e 4.0–4.3)", settings.legacy]);

  let lastError = null;
  for (const [label, arg] of attempts) {
    try {
      LOG(`transformInto: пробую ${label}`);
      await druid.transformInto(form, arg, { renderSheet: false });
      const created = findPolymorphOf(druid).filter(a => !before.has(a.id));
      const beast = created[0] ?? (druid.isToken ? druid : null);
      if (beast || druid.isToken) return { ok: true, beast, via: label };
      lastError = new Error("transformInto отработал, но нового актора нет");
      WARN(lastError.message, "-", label);
    } catch (e) {
      lastError = e;
      WARN(`transformInto (${label}) упал:`, e);
      // если актор всё-таки создался — не пробуем второй раз
      const created = findPolymorphOf(druid).filter(a => !before.has(a.id));
      if (created.length) return { ok: true, beast: created[0], via: `${label} (с ошибкой)` };
    }
  }
  return { ok: false, error: lastError?.message ?? "неизвестная ошибка" };
}

// ══════════════════════════════════════════════════════════
//  ПЕРЕНОС ИЗБЫТОЧНОГО УРОНА
//  MIDI-QOL кладёт в damageItem сырые числа ДО обрезки по 0 HP.
//  Ловим их заранее и держим 5 секунд — этого хватает.
// ══════════════════════════════════════════════════════════

const rawDamage = new Map();   // uuid актора ИЛИ токена -> { total, at }

function noteDamage(uuids, total) {
  if (!Number.isFinite(total) || total <= 0) return;
  for (const u of uuids) if (u) rawDamage.set(u, { total, at: Date.now() });
}

function rememberDamage(...args) {
  try {
    // ищем в аргументах объект, похожий на damageItem MIDI-QOL
    const pool = [];
    for (const a of args) {
      if (!a || typeof a !== "object") continue;
      pool.push(a);
      if (a.damageItem) pool.push(a.damageItem);
      if (Array.isArray(a.damageList)) pool.push(...a.damageList);
    }
    for (const d of pool) {
      const total = Number(d?.totalDamage ?? d?.appliedDamage ?? d?.damageTotal);
      noteDamage([d?.actorUuid, d?.tokenUuid, d?.actor?.uuid, d?.document?.uuid], total);
    }
  } catch (e) { WARN("rememberDamage:", e); }
}

for (const hook of ["midi-qol.preTargetDamageApplication", "midi-qol.damageApplied",
                    "midi-qol.preApplyDamage"]) {
  Hooks.on(hook, (...args) => rememberDamage(...args));
}

// dnd5e отдаёт сумму урона отдельным аргументом (ручное применение, без MIDI)
Hooks.on("dnd5e.preApplyDamage", (actor, amount) => {
  const total = Number(typeof amount === "object" ? amount?.value : amount);
  noteDamage([actor?.uuid, actor?.token?.uuid], Math.abs(total));
});

function resolveRawDamage(actor, options) {
  const keys = [actor.uuid, actor.token?.uuid,
                ...(actor.getActiveTokens?.(false, true) ?? []).map(t => t.uuid)];
  for (const k of keys) {
    const rec = k ? rawDamage.get(k) : null;
    if (rec && (Date.now() - rec.at) < 5000) return rec.total;
  }
  const dhp = Number(options?.dhp ?? options?.dnd5e?.damageTaken ?? NaN);
  if (Number.isFinite(dhp)) return Math.abs(dhp);
  return null;
}

// ══════════════════════════════════════════════════════════
//  АВТО-ВОЗВРАТ ПРИ 0 HP  (только на клиенте ГМа)
// ══════════════════════════════════════════════════════════

const reverting = new Set();     // actor.id, чтобы не сработать дважды
const overflowOf = new Map();    // actor.id -> число

Hooks.on("preUpdateActor", (actor, changed, options) => {
  try {
    if (!game.user.isGM) return;
    if (!setting(S.autoRevert, true)) return;
    const newHP = foundry.utils.getProperty(changed, "system.attributes.hp.value");
    if (newHP === undefined || newHP === null || newHP > 0) return;
    if (!actor.getFlag(SCOPE, KEY)) return;

    const oldHP   = Number(actor.system?.attributes?.hp?.value ?? 0) || 0;
    const oldTemp = Number(actor.system?.attributes?.hp?.temp ?? 0) || 0;
    const raw = resolveRawDamage(actor, options);
    let overflow = 0;
    if (setting(S.carryOver, true)) {
      if (raw === null) WARN(`не удалось определить сырой урон для ${actor.name} — переносить нечего (перенос = 0).`);
      else overflow = Math.max(0, Math.round(raw - oldHP - oldTemp));
    }
    overflowOf.set(actor.id, overflow);
    LOG(`${actor.name}: 0 HP. Было ${oldHP}(+${oldTemp}), сырой урон ${raw ?? "?"}, перенос ${overflow}.`);
  } catch (e) { ERR("preUpdateActor:", e); }
});

Hooks.on("updateActor", async (actor, changed) => {
  try {
    if (!game.user.isGM) return;
    if (!setting(S.autoRevert, true)) return;
    const newHP = foundry.utils.getProperty(changed, "system.attributes.hp.value");
    if (newHP === undefined || newHP === null || newHP > 0) return;
    if (!actor.getFlag(SCOPE, KEY)) return;
    if (reverting.has(actor.id)) return;
    reverting.add(actor.id);

    const overflow = overflowOf.get(actor.id) ?? 0;
    overflowOf.delete(actor.id);
    LOG(`авто-возврат: ${actor.name}, перенос урона ${overflow}.`);
    await revertActor(actor, { overflow, reason: "zero-hp" });
  } catch (e) {
    ERR("updateActor/авто-возврат:", e);
  } finally {
    reverting.delete(actor.id);
  }
});

// ══════════════════════════════════════════════════════════
//  ОСНОВНЫЕ ОПЕРАЦИИ (исполняются на ГМе)
// ══════════════════════════════════════════════════════════

async function playTransformAnimation(tokenDocs, { revert = false } = {}) {
  try {
    if (!game.modules.get("sequencer")?.active || typeof Sequence === "undefined") return;
    const candidates = revert
      ? ["jb2a.magic_signs.circle.02.abjuration.loop.purple",
         "jb2a.magic_signs.circle.02.transmutation.loop.purple",
         "jb2a.misty_step.01.purple"]
      : ["jb2a.magic_signs.circle.02.transmutation.loop.purple",
         "jb2a.magic_signs.circle.02.conjuration.loop.purple",
         "jb2a.misty_step.01.purple"];
    const file = candidates.find(c => Sequencer.Database.entryExists(c));
    if (!file) { LOG("анимация пропущена: ни один ключ JB2A не найден."); return; }

    const seq = new Sequence();
    for (const td of tokenDocs) {
      const obj = td?.object ?? td;
      if (!obj) continue;
      seq.effect().file(file).atLocation(obj).scaleToObject(2.2)
         .fadeIn(300).fadeOut(600).duration(1800).belowTokens(false);
    }
    await seq.play();
  } catch (e) { WARN("анимация превращения:", e); }
}

function tokensOfActor(actorId) {
  const out = [];
  for (const scene of game.scenes) {
    for (const td of scene.tokens) if (td.actorId === actorId) out.push(td);
  }
  return out;
}

// Токены конкретного актора. Для непривязанного (synthetic) актора
// токен ровно один — тот, в котором он живёт: по id базового актора
// искать нельзя, зацепим чужие токены того же NPC.
function tokensFor(actorDoc) {
  if (!actorDoc) return [];
  if (actorDoc.isToken) return actorDoc.token ? [actorDoc.token] : [];
  return tokensOfActor(actorDoc.id);
}

async function spendWildShapeUse(actor, cost = 1) {
  const item = wildShapeItemOf(actor);
  const u = usesOf(item);
  if (!item || !u) return { ok: true, skipped: true };
  if (u.value < cost) return { ok: false, error: `использований «${item.name}» не осталось (${u.value}/${u.max})` };
  try {
    if (u.hasSpent) await item.update({ "system.uses.spent": (item.system.uses.spent ?? 0) + cost });
    else            await item.update({ "system.uses.value": Math.max(0, u.value - cost) });
    return { ok: true, left: u.value - cost, max: u.max, name: item.name };
  } catch (e) {
    ERR("списание использования:", e);
    return { ok: true, skipped: true };
  }
}

async function transformActor(payload = {}) {
  const { druidUuid, formUuid, tokenUuid, userId, keepFeats = true, keepItems = false } = payload;

  const { actor: druid } = await resolveAny(druidUuid);
  const form = await foundry.utils.fromUuid(formUuid);
  if (!druid) return { ok: false, error: "актор друида не найден" };
  if (!form)  return { ok: false, error: "статблок формы не найден" };
  if (druid.getFlag("dnd5e", "isPolymorphed")) return { ok: false, error: "актор уже превращён" };

  const formSource = form.toObject(false);
  const rules = rulesFor(druid);
  const check = checkForm(entryToForm(formSource, form.uuid, "проверка"), rules, new Set(allowedUuids()));
  if (!check.allowed && !game.users.get(userId)?.isGM) {
    return { ok: false, error: `форма недоступна: ${check.reason}` };
  }

  const elemental = isElemental(typeWordOf(formSource));
  if (rules.enforceUses) {
    const spend = await spendWildShapeUse(druid, elemental ? 2 : 1);
    if (!spend.ok) return { ok: false, error: spend.error };
  }

  const settings = transformSettings({ keepFeats, keepItems });
  const res = await doTransform(druid, form, settings);
  if (!res.ok) return { ok: false, error: `dnd5e не смог превратить: ${res.error}` };

  const beast = res.beast ?? druid;

  // Владение новым актором — как у друида, плюс явно самому игроку.
  // У непривязанного токена отдельного актора нет: права и папку не трогаем.
  try {
    const changes = {
      [`flags.${SCOPE}.${KEY}`]: {
        version: VERSION,
        druidActorId: druid.id,
        druidActorUuid: druid.uuid,
        druidName: druid.name,
        formName: form.name,
        formUuid: form.uuid,
        cr: parseCR(foundry.utils.getProperty(form, "system.details.cr")),
        elemental: !!elemental,
        byUser: userId ?? game.user.id,
        startedAt: Date.now(),
        via: res.via,
      },
    };
    if (!beast.isToken) {
      const ownership = foundry.utils.deepClone(druid.ownership ?? {});
      if (userId) ownership[userId] = CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER;
      changes.ownership = ownership;
      changes.folder = druid.folder?.id ?? null;
    }
    await beast.update(changes);
  } catch (e) { ERR("не смог выставить права/флаги на форме:", e); }

  // Токены: имя и анимация.
  const toks = tokensFor(beast);
  if (setting(S.renameTokens, true) && toks.length) {
    try {
      for (const td of toks) await td.update({ name: `${druid.name} (${form.name})` });
    } catch (e) { WARN("переименование токена:", e); }
  }
  await playTransformAnimation(toks);

  const hp = beast.system?.attributes?.hp ?? {};
  await ChatMessage.create({ flags:{"gm-hub":{notice:true}},
    speaker: { alias: "Дикая форма" },
    content: `
      <div style="border-left:3px solid #4caf50;padding-left:8px">
        <p style="margin:0 0 4px"><b>${druid.name}</b> принимает облик — <b>${form.name}</b>.</p>
        <p style="margin:0;font-size:11px;opacity:.8">
          CR ${crLabel(parseCR(foundry.utils.getProperty(form, "system.details.cr")) ?? 0)} ·
          HP ${hp.value ?? "?"}/${hp.max ?? "?"} ·
          КД ${beast.system?.attributes?.ac?.value ?? "?"}
        </p>
      </div>`,
  });

  LOG(`${druid.name} → ${form.name} (актор ${beast.id}, ${res.via})`);
  return {
    ok: true,
    beastActorUuid: beast.uuid,
    formName: form.name,
    hp: { value: hp.value ?? null, max: hp.max ?? null },
    tokenUuid: toks[0]?.uuid ?? tokenUuid ?? null,
  };
}

async function revertActor(beast, { overflow = 0, userId, reason = "manual" } = {}) {
  if (!beast) return { ok: false, error: "актор не найден" };
  const ws = beast.getFlag(SCOPE, KEY) ?? null;
  if (!beast.getFlag("dnd5e", "isPolymorphed") && !ws) {
    return { ok: false, error: "этот актор не в дикой форме" };
  }

  const toks = tokensFor(beast);
  const tokenUuids = toks.map(t => t.uuid);
  const formName = ws?.formName ?? beast.name;
  const druidName = ws?.druidName ?? null;

  await playTransformAnimation(toks, { revert: true });

  try {
    await beast.revertOriginalForm({ renderSheet: false });
  } catch (e) {
    ERR("revertOriginalForm упал:", e);
    return { ok: false, error: e.message };
  }

  // после возврата токены указывают на актора друида
  let druid = null;
  for (const uuid of tokenUuids) {
    const td = await foundry.utils.fromUuid(uuid);
    if (td?.actor) { druid = td.actor; break; }
  }
  druid ??= ws?.druidActorId ? game.actors.get(ws.druidActorId) : null;

  if (druid) {
    // имя токена вернуть (если переименовывали)
    try {
      for (const uuid of tokenUuids) {
        const td = await foundry.utils.fromUuid(uuid);
        if (td && td.name !== druid.prototypeToken?.name && setting(S.renameTokens, true)) {
          await td.update({ name: druid.prototypeToken?.name ?? druid.name });
        }
      }
    } catch (e) { WARN("возврат имени токена:", e); }

    if (overflow > 0) {
      try {
        await druid.applyDamage(overflow);
        LOG(`перенесён избыточный урон ${overflow} на ${druid.name}.`);
      } catch (e) { ERR("перенос урона:", e); }
    }

    // если друид жив — снять «мертв/без сознания», прилетевшие зверю
    try {
      const hpNow = Number(druid.system?.attributes?.hp?.value ?? 0) || 0;
      if (hpNow > 0) {
        for (const uuid of tokenUuids) {
          const td = await foundry.utils.fromUuid(uuid);
          const st = (td?.actor?.effects ?? []).filter(e =>
            [...(e.statuses ?? [])].some(s => ["dead", "unconscious"].includes(s)));
          for (const e of st) await e.delete();
          if (td?.overlayEffect) await td.update({ overlayEffect: "" });
        }
      }
    } catch (e) { WARN("снятие статусов после возврата:", e); }
  }

  const dmgLine = overflow > 0
    ? `<p style="margin:0;font-size:11px;color:#c06a6a">Избыточный урон перенесён на друида: <b>${overflow}</b>.</p>`
    : "";
  await ChatMessage.create({ flags:{"gm-hub":{notice:true}},
    speaker: { alias: "Дикая форма" },
    content: `
      <div style="border-left:3px solid #8a2be2;padding-left:8px">
        <p style="margin:0 0 4px"><b>${druidName ?? druid?.name ?? "Друид"}</b> покидает облик
        <b>${formName}</b>${reason === "zero-hp" ? " — форма разрушена" : ""}.</p>
        ${dmgLine}
      </div>`,
  });

  LOG(`возврат: ${formName} → ${druid?.name ?? "?"} (причина: ${reason})`);
  return { ok: true, druidActorUuid: druid?.uuid ?? null, overflow };
}
// ══════════════════════════════════════════════════════════
//  ОКНА НАСТРОЕК ПОДМОДУЛЯ
//
//  Оба окна — обычные FormApplication, которые открывает ядро из
//  общего меню GM Hub. Разметку рисуем целиком сами в _renderInner,
//  без файлов шаблонов: деплой одного wildshape.js достаточен.
// ══════════════════════════════════════════════════════════
const esc = (s) => String(s ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Сколько в компендиуме зверей/элементалей — считаем один раз за сессию.
const packCounts = new Map();
async function countPack(p) {
  if (packCounts.has(p.collection)) return packCounts.get(p.collection);
  let res;
  try {
    const list = [...await p.getIndex({ fields: ["system.details.type.value"] })];
    res = {
      ok: true, total: list.length,
      beasts: list.filter(e => { const w = typeWordOf(e); return isBeast(w) || isElemental(w); }).length,
    };
  } catch (e) { res = { ok: false, total: 0, beasts: 0, error: e.message }; }
  packCounts.set(p.collection, res);
  return res;
}

// ══════════════════════════════════════════════════════════
//  ОКНА НАСТРОЕК — на Dialog
//
//  Делаем ровно так же, как каталог форм в макросе Wild_Shape.js:
//  Dialog с готовой разметкой + render-колбэк, который вешает
//  обработчики. Этот путь в проекте проверен и работает, в отличие
//  от кастомного FormApplication (окно выходило пустым).
//
//  Разметка и «оживление» вынесены в чистые функции — их можно
//  проверять отдельно от Foundry.
// ══════════════════════════════════════════════════════════

// ─── Данные для окна библиотек ────────────────────────────
async function librariesData() {
  const chosen = selectedPackIds();
  const packs = [];
  for (const p of game.packs ?? []) {
    if (p.documentName !== "Actor") continue;
    const c = await countPack(p);
    packs.push({
      id: p.collection,
      label: p.metadata?.label ?? p.collection,
      visible: !!p.visible,
      checked: chosen.includes(p.collection),
      order: chosen.indexOf(p.collection) + 1,
      ok: c.ok, beasts: c.beasts, total: c.total,
    });
  }
  packs.sort((a, b) =>
    ((a.order || 99) - (b.order || 99)) || (b.beasts - a.beasts) || a.label.localeCompare(b.label, "ru"));
  return { packs, max: MAX_SLOTS, order: chosen };
}

function librariesHTML(data) {
  const rows = data.packs.map(p => `
    <label class="ws-item" style="display:flex;align-items:center;gap:8px;padding:4px 6px;cursor:pointer;
           border-bottom:1px solid rgba(0,0,0,.08)">
      <input type="checkbox" class="ws-pack" data-id="${esc(p.id)}" ${p.checked ? "checked" : ""}>
      <span class="ws-order" style="width:22px;text-align:right;opacity:.7;font-weight:600">${p.checked ? p.order + "." : ""}</span>
      <span style="flex:1;line-height:1.25">
        <b>${esc(p.label)}</b><br>
        <span style="font-size:10px;opacity:.6">${esc(p.id)}${p.visible ? "" : " · скрыт от игроков"}</span>
      </span>
      <span style="font-size:11px;white-space:nowrap;opacity:.85" title="зверей и элементалей / всего акторов">
        ${p.ok ? `<b style="color:${p.beasts ? "#4caf50" : "inherit"}">${p.beasts}</b> <span style="opacity:.6">/ ${p.total}</span>`
               : `<span style="color:#c06a6a">нет доступа</span>`}
      </span>
    </label>`).join("");

  return `
    <div class="ws-root">
      <p style="font-size:12px;margin:0 0 6px">
        Отметьте компендиумы со статблоками и токенами зверей — до <b>${data.max}</b> штук.
        Число справа — сколько в компендиуме зверей и элементалей из общего числа акторов.
        Порядок галочек = приоритет: при совпадении имён побеждает форма из библиотеки с меньшим номером.
      </p>
      <div class="ws-list" style="max-height:400px;overflow-y:auto;border:1px solid var(--color-border-light-tertiary,#7a7971);border-radius:4px">
        ${rows || `<p style="padding:8px">Компендиумов акторов в этом мире не найдено.</p>`}
      </div>
      <p class="ws-status" style="font-size:11px;opacity:.8;margin:6px 0 0"></p>
      <input type="hidden" class="ws-order-value" value="${esc(data.order.join(","))}">
    </div>`;
}

function wireLibraries(root, max = MAX_SLOTS) {
  const boxes  = () => [...root.querySelectorAll("input.ws-pack")];
  const hidden = root.querySelector(".ws-order-value");
  const status = root.querySelector(".ws-status");
  let order = String(hidden?.value ?? "").split(",").filter(Boolean);

  const refresh = () => {
    const checked = boxes().filter(b => b.checked).map(b => b.dataset.id);
    order = [...order.filter(id => checked.includes(id)), ...checked.filter(id => !order.includes(id))];
    if (hidden) hidden.value = order.join(",");
    for (const b of boxes()) {
      const badge = b.closest(".ws-item")?.querySelector(".ws-order");
      if (badge) badge.textContent = b.checked ? `${order.indexOf(b.dataset.id) + 1}.` : "";
    }
    if (status) status.innerHTML = order.length
      ? `Отмечено: <b>${order.length}</b> из ${max}.`
      : "Ничего не отмечено — формы ищутся во <b>всех</b> компендиумах акторов (возможны дубли «Волк» / «Wolf»).";
  };

  for (const b of boxes()) {
    b.addEventListener("change", (ev) => {
      const el = ev.currentTarget;
      if (el.checked && boxes().filter(x => x.checked).length > max) {
        el.checked = false;
        GMHub.notify?.("warn", `Дикая форма: не больше ${max} библиотек.`);
      }
      refresh();
    });
  }
  refresh();
  return () => order.slice(0, max);
}

async function openLibrariesDialog() {
  const data = await librariesData();
  let read = () => data.order;

  return foundry.appv1.api.Dialog.wait({
    title: `Дикая форма — библиотеки форм (v${VERSION})`,
    content: librariesHTML(data),
    buttons: {
      save: {
        icon: '<i class="fas fa-save"></i>', label: "Сохранить",
        callback: async () => {
          const final = read();
          for (let i = 1; i <= MAX_SLOTS; i++) {
            const want = final[i - 1] ?? "";
            if (String(setting(slotKey(i), "")) !== want) await game.settings.set(MODULE_ID, slotKey(i), want);
          }
          await game.settings.set(MODULE_ID, S.packs, "");
          LOG(`библиотеки сохранены: ${final.length ? final.join(", ") : "все компендиумы"}`);
          GMHub.notify?.("info", `Дикая форма: библиотек выбрано — ${final.length || "все компендиумы"}.`);
        },
      },
      cancel: { icon: '<i class="fas fa-times"></i>', label: "Отмена" },
    },
    default: "save",
    close: () => null,
    render: (html) => {
      const root = html?.[0] ?? html;
      if (root?.querySelectorAll) read = wireLibraries(root);
    },
  }, { width: 640, height: "auto" });
}

// ─── Данные для окна существ ──────────────────────────────
async function creaturesData() {
  const { forms } = await buildCatalog(null, { all: true });
  const chosen = new Set(allowedUuids());
  for (const f of forms) f.checked = chosen.has(f.uuid);
  forms.sort((a, b) => ((a.cr ?? 99) - (b.cr ?? 99)) || a.name.localeCompare(b.name, "ru"));
  return { forms, libraries: selectedPackIds(), chosenCount: forms.filter(f => f.checked).length };
}

// Карточка — как в каталоге макроса, плюс галочка в углу:
// зелёная с «птичкой» = форма разрешена, серая пустая = нет.
function creatureCardHTML(f, i) {
  const speeds = [
    f.movement.walk ? `${f.movement.walk}` : null,
    f.movement.swim ? `🌊${f.movement.swim}` : null,
    f.movement.fly ? `🕊${f.movement.fly}` : null,
    f.movement.climb ? `⛰${f.movement.climb}` : null,
  ].filter(Boolean).join(" · ");

  return `
    <div class="wc-card" data-i="${i}" data-uuid="${esc(f.uuid)}"
         data-name="${esc(f.name.toLowerCase())}" data-cr="${f.cr ?? -1}"
         title="${esc(f.name)} · ${esc(f.source)}"
         style="position:relative;cursor:pointer;border:1px solid var(--color-border-light-tertiary,#666);
                border-radius:5px;padding:6px;text-align:center;background:rgba(0,0,0,.12)">
      <div class="wc-mark"
           style="position:absolute;top:4px;left:4px;width:22px;height:22px;border-radius:4px;
                  display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;
                  border:2px solid #777;background:rgba(0,0,0,.35);color:transparent">✓</div>
      <img src="${esc(f.img)}" draggable="false"
           style="width:100%;height:92px;object-fit:contain;border:none;background:rgba(0,0,0,.15);border-radius:4px">
      <div style="font-size:12px;font-weight:600;margin-top:4px;line-height:1.2">${esc(f.name)}</div>
      <div style="font-size:10px;opacity:.8;margin-top:2px">
        CR ${f.cr === null ? "?" : esc(f.crLabel)} · HP ${f.hp ?? "?"} · КД ${f.ac ?? "?"}
      </div>
      <div style="font-size:10px;opacity:.65">${esc(f.sizeLabel)}${speeds ? " · " + speeds : ""}</div>
    </div>`;
}

function creaturesHTML(data) {
  const cards = data.forms.map((f, i) => creatureCardHTML(f, i)).join("");
  const libs = data.libraries.length
    ? `Библиотек выбрано: <b>${data.libraries.length}</b>.`
    : `Библиотеки не выбраны — показаны звери из <b>всех</b> компендиумов.`;

  return `
    <div class="wc-root">
      <p style="font-size:12px;margin:0 0 6px">
        ${libs} Найдено существ: <b>${data.forms.length}</b>.
        Щёлкните по карточке — <b style="color:#4caf50">зелёная галочка</b> в углу значит,
        что форма доступна игрокам. Ничего не отмечено — список не применяется, работают только правила.
      </p>

      <div style="display:flex;gap:6px;align-items:center;margin-bottom:6px;flex-wrap:wrap">
        <input type="text" class="wc-search" placeholder="Поиск: волк, bear…" style="flex:1;min-width:150px">
        <select class="wc-cr" style="width:130px">
          <option value="">CR: любой</option>
          <option value="0.25">до 1/4</option>
          <option value="0.5">до 1/2</option>
          <option value="1">до 1</option>
          <option value="2">до 2</option>
          <option value="3">до 3</option>
          <option value="5">до 5</option>
        </select>
        <button type="button" class="wc-all">Отметить видимые</button>
        <button type="button" class="wc-none">Снять видимые</button>
      </div>

      <div class="wc-list" style="max-height:420px;min-height:140px;overflow-y:auto;display:grid;
           grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;padding:4px;
           border:1px solid var(--color-border-light-tertiary,#7a7971);border-radius:4px">
        ${cards || `<p style="padding:8px;grid-column:1/-1">В выбранных библиотеках зверей не нашлось.
                    Проверьте экран «Библиотеки форм»: там у каждого компендиума показано число зверей.</p>`}
      </div>

      <p class="wc-status" style="font-size:11px;opacity:.8;margin:6px 0 0"></p>
    </div>`;
}

function wireCreatures(root, initiallyChecked = []) {
  const picked = new Set(initiallyChecked);
  const cards = [...root.querySelectorAll(".wc-card")];
  const search = root.querySelector(".wc-search");
  const crSel  = root.querySelector(".wc-cr");
  const status = root.querySelector(".wc-status");

  const paint = (card) => {
    const on = picked.has(card.dataset.uuid);
    const mark = card.querySelector(".wc-mark");
    if (mark) {
      mark.style.background = on ? "#4caf50" : "rgba(0,0,0,.35)";
      mark.style.borderColor = on ? "#4caf50" : "#777";
      mark.style.color = on ? "#fff" : "transparent";
    }
    card.style.outline = on ? "2px solid #4caf50" : "none";
    card.style.opacity = on ? "1" : ".75";
  };

  const visible = () => cards.filter(c => c.style.display !== "none");

  const refreshStatus = () => {
    status.innerHTML = picked.size
      ? `Разрешено форм: <b>${picked.size}</b>. Показано: ${visible().length} из ${cards.length}.`
      : `Ничего не отмечено — список не применяется, работают только правила. Показано: ${visible().length} из ${cards.length}.`;
  };

  const apply = () => {
    const q = (search?.value ?? "").trim().toLowerCase();
    const cap = !crSel?.value ? null : Number(crSel.value);
    for (const c of cards) {
      const cr = Number(c.dataset.cr);
      const okName = !q || c.dataset.name.includes(q);
      const okCR = cap === null || (cr >= 0 && cr <= cap);
      c.style.display = (okName && okCR) ? "" : "none";
    }
    refreshStatus();
  };

  for (const c of cards) {
    c.addEventListener("click", () => {
      const uuid = c.dataset.uuid;
      if (picked.has(uuid)) picked.delete(uuid); else picked.add(uuid);
      paint(c);
      refreshStatus();
    });
    paint(c);
  }

  search?.addEventListener("input", apply);
  crSel?.addEventListener("change", apply);
  root.querySelector(".wc-all")?.addEventListener("click", () => {
    for (const c of visible()) { picked.add(c.dataset.uuid); paint(c); }
    refreshStatus();
  });
  root.querySelector(".wc-none")?.addEventListener("click", () => {
    for (const c of visible()) { picked.delete(c.dataset.uuid); paint(c); }
    refreshStatus();
  });

  apply();
  return () => [...picked];
}

async function openCreaturesDialog() {
  GMHub.notify?.("info", "Дикая форма: собираю список существ…");
  const data = await creaturesData();
  let read = () => data.forms.filter(f => f.checked).map(f => f.uuid);

  return foundry.appv1.api.Dialog.wait({
    title: `Дикая форма — разрешённые существа (v${VERSION})`,
    content: creaturesHTML(data),
    buttons: {
      save: {
        icon: '<i class="fas fa-save"></i>', label: "Сохранить",
        callback: async () => {
          const picked = read();
          await game.settings.set(MODULE_ID, S.allowed, picked);
          LOG(`разрешённых существ: ${picked.length}`);
          GMHub.notify?.("info", picked.length
            ? `Дикая форма: разрешено существ — ${picked.length}.`
            : "Дикая форма: список существ очищен — работают только правила.");
        },
      },
      cancel: { icon: '<i class="fas fa-times"></i>', label: "Отмена" },
    },
    default: "save",
    close: () => null,
    render: (html) => {
      const root = html?.[0] ?? html;
      if (root?.querySelectorAll) read = wireCreatures(root, allowedUuids());
    },
  }, { width: 820, height: 700, resizable: true });
}

// ─── Регистрация экранов в общем меню хаба ────────────────
GMHub.registerConfig({
  submodule: KEY,
  label: `Дикая форма друида (v${VERSION})`,
  icon: "fas fa-paw",
  hint: "Откуда брать формы, кто из них доступен игрокам и как работает превращение.",
  order: 10,
  screens: [
    {
      key: "libraries",
      label: "Библиотеки форм",
      icon: "fas fa-book",
      hint: "Компендиумы со статблоками и токенами зверей — до 10 штук.",
      open: () => openLibrariesDialog(),
      badge: () => {
        const n = selectedPackIds().length;
        return n ? `${n} выбрано` : "все компендиумы";
      },
    },
    {
      key: "creatures",
      label: "Разрешённые существа",
      icon: "fas fa-list-check",
      hint: "Отметить конкретных зверей из выбранных библиотек. Доступно после выбора библиотек.",
      open: () => openCreaturesDialog(),
      enabled: () => selectedPackIds().length > 0,
      badge: () => {
        const n = allowedUuids().length;
        return n ? `${n} отмечено` : "не задан";
      },
    },
    {
      key: "rules",
      label: "Правила и поведение",
      icon: "fas fa-scale-balanced",
      hint: "Лимиты CR, чем ограничивать выбор, поведение при 0 HP и мелочи.",
      fields: [
        { setting: S.restrict, type: "select", choices: RESTRICT_CHOICES,
          label: "Чем ограничивать выбор форм",
          hint: "«Только список» удобен, если CR в вашей библиотеке читается неправильно." },
        { setting: S.moonFormula, type: "select", choices: MOON_FORMULA_CHOICES,
          label: "Круг Луны: максимальный CR",
          hint: "По PHB 2014 друид Луны 6-го уровня превращается в существо CR 2 (6 ÷ 3). Здесь формулу можно сменить на домашнюю." },
        { setting: S.maxCROverride, type: "number", min: 0, max: 30, step: 0.25, default: 0,
          label: "Ручной потолок CR (0 — не трогать)",
          hint: "Жёстко задаёт максимальный CR для всех друидов, игнорируя таблицу уровней." },
        { setting: S.blockUnknownCR, type: "boolean",
          label: "Блокировать формы, у которых не прочитался CR",
          hint: "По умолчанию выключено: такие формы показываются с пометкой «CR не определён», но выбрать их можно." },
        { setting: S.folder, type: "select", choices: FOLDER_CHOICES,
          label: "Папка мира с формами",
          hint: "Акторы из этой папки добавляются к каталогу. Подпапки учитываются." },
        { setting: S.moonElem, type: "boolean",
          label: "Элементаль для Круга Луны с 10-го уровня",
          hint: "Пускать элементалей CR 5 в каталог." },
        { setting: S.autoRevert, type: "boolean",
          label: "Авто-возврат при 0 HP",
          hint: "Когда HP звериной формы падают до 0, друид возвращается в свой облик." },
        { setting: S.carryOver, type: "boolean",
          label: "Переносить избыточный урон на друида",
          hint: "Остаток урона сверх HP зверя применяется к друиду (правило PHB)." },
        { setting: S.enforceUses, type: "boolean",
          label: "Тратить использования «Дикого облика»",
          hint: "Включать только если на самом умении выключен Consume: Item Uses, иначе двойное списание." },
        { setting: S.renameTokens, type: "boolean",
          label: "Переименовывать токен в форме",
          hint: "Токен зовётся «Имя друида (Зверь)» — удобно в трекере инициативы." },
      ],
    },
  ],
});

// ══════════════════════════════════════════════════════════
//  РЕГИСТРАЦИЯ В ХАБЕ
// ══════════════════════════════════════════════════════════

GMHub.register({
  name: KEY,

  gm: {
    // Превратить. payload: { druidUuid, formUuid, tokenUuid, userId, keepFeats, keepItems }
    transform: async (payload) => {
      try { return await transformActor(payload); }
      catch (e) { ERR("transform:", e); return { ok: false, error: e.message }; }
    },

    // Вернуть облик. payload: { uuid (актор зверя или его токен), overflow, userId }
    revert: async (payload = {}) => {
      try {
        const { actor } = await resolveAny(payload.uuid);
        if (!actor) return { ok: false, error: "актор не найден" };
        if (reverting.has(actor.id)) return { ok: false, error: "возврат уже выполняется" };
        reverting.add(actor.id);
        try { return await revertActor(actor, { ...payload, reason: payload.reason ?? "manual" }); }
        finally { reverting.delete(actor.id); }
      } catch (e) { ERR("revert:", e); return { ok: false, error: e.message }; }
    },

    // Каталог глазами ГМа — на случай, если компендиум скрыт от игроков.
    catalogAsGM: async (actorUuid, opts) => {
      try { return await buildCatalog(actorUuid, opts); }
      catch (e) { ERR("catalogAsGM:", e); return { rules: null, forms: [] }; }
    },

    // Ручное снятие лимитов конкретному актору (ГМ-команда).
    setOverride: async (actorUuid, override) => {
      const { actor } = await resolveAny(actorUuid);
      if (!actor) return false;
      if (!override) await actor.unsetFlag(SCOPE, "wildshapeOverride");
      else await actor.setFlag(SCOPE, "wildshapeOverride", override);
      return true;
    },
  },

  local: {
    polymorphCatalog, polymorphBeast,
    // Правила для актора: уровень, круг, лимиты, использования.
    rules: async (actorUuid) => {
      const { actor } = await resolveAny(actorUuid);
      return actor ? rulesFor(actor) : null;
    },

    // Каталог форм у вызывающего клиента.
    catalog: async (actorUuid, opts = {}) => {
      const res = await buildCatalog(actorUuid, opts);
      if (res.forms.length) return res;
      // компендиумы скрыты от игрока — спросим ГМа
      LOG("локально форм не нашлось, запрашиваю каталог у ГМа.");
      const viaGM = await GMHub.invoke(`${KEY}.catalogAsGM`, actorUuid, opts);
      return viaGM ?? res;
    },

    // Состояние: превращён ли актор/токен.
    state: async (uuid) => {
      const { actor, token } = await resolveAny(uuid);
      if (!actor) return { ok: false, transformed: false };
      const ws = actor.getFlag(SCOPE, KEY) ?? null;
      const poly = !!actor.getFlag("dnd5e", "isPolymorphed");
      return {
        ok: true,
        transformed: poly || !!ws,
        managed: !!ws,
        formName: ws?.formName ?? (poly ? actor.name : null),
        druidName: ws?.druidName ?? null,
        elemental: !!ws?.elemental,
        actorUuid: actor.uuid,
        tokenUuid: token?.uuid ?? null,
        hp: {
          value: actor.system?.attributes?.hp?.value ?? null,
          max:   actor.system?.attributes?.hp?.max ?? null,
        },
      };
    },

    // Помощник ГМу: какой компендиум выбрать в настройке библиотеки.
    // Печатает таблицу «сколько зверей и элементалей в каждом компендиуме»
    // и возвращает те же данные массивом.
    libraries: async () => {
      const rows = [];
      for (const p of game.packs ?? []) {
        if (p.documentName !== "Actor") continue;
        let beasts = null, total = null, note = "";
        try {
          const list = [...await p.getIndex({ fields: ["system.details.type.value"] })];
          total = list.length;
          beasts = list.filter(e => { const w = typeWordOf(e); return isBeast(w) || isElemental(w); }).length;
        } catch (e) { note = `нет доступа: ${e.message}`; }
        rows.push({
          id: p.collection,
          "название": p.metadata?.label ?? p.collection,
          "зверей": beasts,
          "всего": total,
          "виден игрокам": !!p.visible,
          ...(note ? { "примечание": note } : {}),
        });
      }
      rows.sort((a, b) => (b["зверей"] ?? -1) - (a["зверей"] ?? -1));
      const chosen = selectedPackIds();
      console.log(`gm-hub/wildshape | компендиумы акторов (выбраны сейчас: ` +
                  `${chosen.length ? chosen.join(", ") : "все"}):`);
      console.table(rows);
      return rows;
    },

    // Диагностика: что реально загружено и зарегистрировано в этом мире.
    // Если UI ведёт себя не так, как ожидается — начинать отсюда.
    diagnose: () => {
      const keys = [...game.settings.settings.keys()].filter(k => k.includes(KEY));
      const slots = {};
      for (let i = 1; i <= MAX_SLOTS; i++) slots[slotKey(i)] = setting(slotKey(i), "(нет настройки)");
      const out = {
        версия: VERSION,
        слотов: MAX_SLOTS,
        "зарегистрировано настроек": keys.length,
        "ключи настроек": keys,
        "значения слотов": slots,
        "легаси-строка": setting(S.packs, "(нет настройки)"),
        "выбранные библиотеки": selectedPackIds(),
        "компендиумов в списке выбора": Object.keys(PACK_CHOICES_MORE).length - 1,
        "разрешённых существ": allowedUuids().length,
        "режим ограничений": restrictMode(),
        "формула Луны": setting(S.moonFormula, "raw"),
        "ручной потолок CR": setting(S.maxCROverride, 0),
        "окно библиотек": typeof openLibrariesDialog === "function" ? "есть" : "нет",
        "окно существ": typeof openCreaturesDialog === "function" ? "есть" : "нет",
        "экраны в ядре": GMHub.configs?.().find(c => c.submodule === KEY)?.screens ?? "ядро старое",
        "ядро": GMHub.VERSION ?? "до 2.0.0",
        "module.json": game.modules.get(MODULE_ID)?.version ?? "?",
        "Foundry": game.version ?? game.data?.version,
        dnd5e: game.system?.version,
      };
      console.log("gm-hub/wildshape | диагностика:", out);
      return out;
    },

    // Открыть окна из консоли/макроса, минуя меню.
    configure: (which = "libraries") => {
      if (!game.user.isGM) { WARN("настройки — только для ГМа."); return null; }
      return which === "creatures" ? openCreaturesDialog() : openLibrariesDialog();
    },

    // Как подмодуль прочитал CR у первых форм библиотеки — для разбора
    // случаев «CR определяется неправильно».
    crSample: async (limit = 15) => {
      const { forms } = await buildCatalog(null, { all: true });
      const rows = forms.slice(0, limit).map(f => ({
        "существо": f.name, "CR (распознан)": f.crLabel, "CR (число)": f.cr,
        "источник": f.source, uuid: f.uuid,
      }));
      console.table(rows);
      return rows;
    },

    version: () => VERSION,

    // Чистые функции разметки — чтобы окна можно было проверять
    // отдельно от Foundry (и из консоли посмотреть, что построилось).
    _ui: {
      librariesData, librariesHTML, wireLibraries,
      creaturesData, creaturesHTML, wireCreatures,
    },
  },

  onReady: () => LOG(`готов, версия ${VERSION}. dnd5e ${game.system?.version ?? "?"}, ` +
                     `TransformationSetting: ${transformSettings().hasModern ? "есть (4.4+)" : "нет (4.0–4.3)"}.`),
});
