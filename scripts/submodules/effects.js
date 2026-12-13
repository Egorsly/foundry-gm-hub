// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "effects"
//  Активные эффекты на ЦЕЛИ и то, как на них реагируют чужие броски
//  (перехват броска — по тому же принципу, что и "styles").
//
//  ЧЕМ ОТЛИЧАЕТСЯ ОТ "styles"
//  "styles" реагирует на то, что есть у АТАКУЮЩЕГО (боевой стиль,
//  хват оружия). "effects" реагирует на состояние ЦЕЛИ атаки —
//  реестр EFFECTS хранит правила вида «если у цели есть статус X
//  (и выполнено ещё какое-то условие вроде дистанции) — поправь
//  бросок атакующего». Задел на будущее: сюда же лягут другие
//  реакции цели на входящие броски (сопротивления по состоянию,
//  штрафы/бонусы от конкретных Active Effect'ов и т. п.) — реестр
//  расширяется добавлением одной записи, диспетчер трогать не нужно.
//
//  v1.1 · ПОКА РЕАЛИЗОВАНО ТОЛЬКО ОДНО ПРАВИЛО (RAW, PHB):
//    autoCritAdjacent — любая атака, ПОПАВШАЯ по цели в состоянии
//    Парализован / Без сознания / Окаменение, автоматически становится
//    критическим попаданием, если атакующий находится в 5 футах от
//    цели (дальние атаки в упор — тоже, RAW этого не ограничивает
//    рукопашным боем). Совпадает с формулировкой каждого из трёх
//    состояний в PHB: «любая атака, попавшая по существу, является
//    критическим попаданием, если атакующий находится от него в 5 фт».
//    Преимущество атак по такой цели и авто-провал спасов Тел/Лов —
//    даёт сам статус-эффект системы, отдельно автоматизировать не надо.
//
//  КАК СРАБАТЫВАЕТ (v1.1, 25.09.2026)
//  На броске УРОНА — хук dnd5e.preRollDamage: если цель в подходящем
//  состоянии и вплотную, выставляем config.isCritical = true (+ в
//  options каждого броска) — это та самая галочка «Критический удар»
//  диалога урона. Урон катится после попадания, поэтому промах критом
//  не станет. Если MIDI знает воркфлоу и цели нет среди hitTargets —
//  правило молчит.
//
//  ⚠ v1.0 вешало правило на бросок АТАКИ и писало
//  config.rolls[0].options.critical = true. У D20Roll это ПОРОГ крита
//  (число), а не галочка: любой бросок становился критом и попаданием.
//
//  ОГРАНИЧЕНИЕ: если атака нацелена сразу на НЕСКОЛЬКО целей одним
//  броском (редкость для одиночной атаки оружием), форс-крит выставится
//  по ПЕРВОЙ подходящей цели из game.user.targets и станет общим для
//  броска — как и с обычным нат.20. Для одиночных атак (обычный случай)
//  это не проблема.
//
//  API:
//    const E = game.modules.get("gm-hub").api.mod("effects");
//    E.list();                                   // все правила реестра
//    E.isEnabled(); E.setEnabled(false);
//    E.explain(attackerTokenId, targetTokenId);   // диагностика
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const LOG = (...a) => console.log("gm-hub/effects |", ...a);

let enabled = true;

// Подписывать в карточке, что сработало (как TAG_FLAVOR в styles)
const TAG_FLAVOR = true;

// ══════════════════════════════════════════════════════════
//  ГЕОМЕТРИЯ — дистанция между токенами в футах (Mirror_Image.js)
// ══════════════════════════════════════════════════════════
function distanceFt(t1, t2) {
  try {
    if (typeof MidiQOL?.computeDistance === "function") {
      const d = MidiQOL.computeDistance(t1, t2, false);
      if (Number.isFinite(d) && d >= 0) return d;
    }
  } catch (_) {}
  const gs = canvas.grid.size, ftCell = canvas.scene?.grid?.distance || 5;
  const dx = Math.abs(t2.center.x - t1.center.x) / gs - (t1.document.width + t2.document.width) / 2;
  const dy = Math.abs(t2.center.y - t1.center.y) / gs - (t1.document.height + t2.document.height) / 2;
  return Math.max(dx, dy, 0) * ftCell;
}

function hasStatus(actor, statusId) {
  try {
    if (actor?.statuses?.has?.(statusId)) return true;
  } catch (_) {}
  // фолбэк для акторов/версий без .statuses — ищем по effects[].statuses
  return !!actor?.effects?.some((e) => {
    const st = e.statuses;
    if (st instanceof Set) return st.has(statusId);
    if (Array.isArray(st)) return st.includes(statusId);
    return false;
  });
}

// ══════════════════════════════════════════════════════════
//  РЕЕСТР ПРАВИЛ
//  hook: "attack" | "damage" (задел — как в styles)
//  apply(ctx) → { ok:true, note } | { ok:false, why }
//  ctx = { attacker, attackerToken, item, activity, target, config, roll }
// ══════════════════════════════════════════════════════════
const EFFECTS = {
  autoCritAdjacent: {
    label: "Авто-крит по беспомощной цели вплотную",
    hook: "damage",
    statuses: ["paralyzed", "unconscious", "petrified"],
    rangeFt: 5,
    apply(ctx) {
      if (!ctx.target?.actor) return { ok: false, why: "нет цели" };
      if (!ctx.attackerToken) return { ok: false, why: "не найден токен атакующего" };
      if (ctx.target.document.parent?.id !== ctx.attackerToken.document.parent?.id)
        return { ok: false, why: "цель на другой сцене" };

      const status = EFFECTS.autoCritAdjacent.statuses.find((id) => hasStatus(ctx.target.actor, id));
      if (!status) return { ok: false, why: "у цели нет подходящего состояния" };

      const dist = distanceFt(ctx.attackerToken, ctx.target);
      if (dist > EFFECTS.autoCritAdjacent.rangeFt)
        return { ok: false, why: `цель дальше ${EFFECTS.autoCritAdjacent.rangeFt} фт (${dist} фт)` };

      // MIDI знает, по кому попали: цель не в hitTargets — не наш случай
      const wf = ctx.workflow;
      if (wf?.hitTargets && wf.hitTargets.size > 0) {
        const hit = [...wf.hitTargets].some(t => (t.id ?? t.document?.id) === ctx.target.id);
        if (!hit) return { ok: false, why: "по цели не попали" };
      }

      const cfg = ctx.config;
      if (!cfg) return { ok: false, why: "нет конфигурации броска" };
      if (cfg.isCritical === true) return { ok: false, why: "крит уже выставлен" };
      cfg.isCritical = true;                                   // галочка «Критический удар» броска урона
      for (const r of cfg.rolls ?? []) (r.options ??= {}).isCritical = true;
      return { ok: true, note: `авто-крит (${ctx.target.name}: ${status}, вплотную)` };
    },
  },
};

// ══════════════════════════════════════════════════════════
//  ДИСПЕТЧЕР (по образцу runStyles в fighting-styles.js)
// ══════════════════════════════════════════════════════════
function runEffects(hookKind, ctx) {
  const notes = [];
  for (const [id, def] of Object.entries(EFFECTS)) {
    if (def.hook !== hookKind) continue;
    try {
      const v = def.apply(ctx);
      if (v?.ok) {
        notes.push(`${def.label}: ${v.note}`);
        LOG(`✓ ${def.label} → ${ctx.target?.name ?? "?"} (атакующий: ${ctx.attacker?.name ?? "?"}): ${v.note}`);
      } else if (v?.why) {
        LOG(`— ${def.label}: пропуск (${v.why})`);
      }
    } catch (err) {
      console.error(`gm-hub/effects | ошибка в правиле «${def.label}» (${id}):`, err);
    }
  }
  return notes;
}

// Воркфлоу MIDI этой активности (если MIDI есть и воркфлоу живой)
function findWorkflow(activity, item) {
  try {
    const W = globalThis.MidiQOL?.Workflow;
    return W?.getWorkflow?.(activity?.uuid) ?? W?.getWorkflow?.(item?.uuid) ?? null;
  } catch (_) { return null; }
}

// Цель: из воркфлоу MIDI (лучи прибивают цель через targetUuids и
// game.user.targets там может быть другим), иначе game.user.targets.
function resolveTarget(wf) {
  const fromWf = wf?.targets ? [...wf.targets][0] : null;
  const tok = fromWf?.object ?? fromWf ?? null;
  if (tok?.document) return tok;
  return Array.from(game.user.targets)[0] ?? null;
}

function buildCtx(hookKind, config, dialog, message) {
  const activity = config?.subject;
  const item = activity?.item ?? config?.item;
  const attacker = item?.actor ?? activity?.actor ?? config?.actor;
  if (!attacker || !item) return null;

  const attackerToken =
    attacker.getActiveTokens?.(true, true)?.[0] ??
    canvas.tokens?.placeables?.find((t) => t.actor === attacker) ??
    null;

  const workflow = findWorkflow(activity, item);
  return {
    attacker,
    attackerToken,
    item,
    activity,
    config,
    workflow,
    target: resolveTarget(workflow),
    roll: config?.rolls?.[0] ?? null,
  };
}

function tag(message, notes) {
  if (!TAG_FLAVOR || !notes.length || !message?.data) return;
  message.data.flavor = `${message.data.flavor ?? ""} · ${notes.join(" · ")}`.trim();
}

Hooks.on("dnd5e.preRollAttack", (config, dialog, message) => {
  if (!enabled) return;
  try {
    const ctx = buildCtx("attack", config, dialog, message);
    if (ctx) tag(message, runEffects("attack", ctx));
  } catch (err) {
    console.error("gm-hub/effects | ошибка в preRollAttackV2:", err);
  }
});

Hooks.on("dnd5e.preRollDamage", (config, dialog, message) => {
  if (!enabled) return;
  try {
    const ctx = buildCtx("damage", config, dialog, message);
    if (ctx) tag(message, runEffects("damage", ctx));
  } catch (err) {
    console.error("gm-hub/effects | ошибка в preRollDamageV2:", err);
  }
});

// ══════════════════════════════════════════════════════════
//  РЕГИСТРАЦИЯ В ХАБЕ
// ══════════════════════════════════════════════════════════
GMHub.register({
  name: "effects",

  local: {
    list: () =>
      Object.fromEntries(
        Object.entries(EFFECTS).map(([id, e]) => [
          id,
          { label: e.label, hook: e.hook, statuses: e.statuses ?? null, rangeFt: e.rangeFt ?? null },
        ])
      ),

    isEnabled: () => enabled,
    setEnabled: (v) => {
      enabled = !!v;
      if (game.user.isGM) game.settings.set("gm-hub", "effectsEnabled", enabled).catch(() => {});
      LOG(`реакции на эффекты цели ${enabled ? "включены" : "выключены"}`);
      return enabled;
    },

    /** Диагностика: что сработает прямо сейчас между двумя токенами сцены */
    explain: (attackerTokenId, targetTokenId) => {
      const attackerToken = canvas.tokens.get(attackerTokenId);
      const target = canvas.tokens.get(targetTokenId);
      if (!attackerToken || !target) return { error: "токен(ы) не найден(ы) на текущей сцене" };

      const ctx = { attacker: attackerToken.actor, attackerToken, item: null, activity: null, workflow: null, target };
      const out = {};
      for (const [id, def] of Object.entries(EFFECTS)) {
        const roll = { options: {} }; // холостой прогон, ничего не сохраняется
        let v;
        try {
          v = def.apply({ ...ctx, roll, config: { rolls: [roll] } });
        } catch (err) {
          v = { ok: false, why: String(err) };
        }
        out[def.label] = v.ok ? `✓ ${v.note}` : `— ${v.why}`;
      }
      LOG("explain:", attackerToken.name, "→", target.name, out);
      return out;
    },
  },

  onReady: () => {
    try {
      enabled = game.settings.get("gm-hub", "effectsEnabled");
    } catch {}
    LOG(
      `готов. Реакции на эффекты цели ${enabled ? "включены" : "выключены"}: ` +
        Object.values(EFFECTS)
          .map((e) => e.label)
          .join(", ")
    );
  },
});

GMHub.registerConfig({
  submodule: "effects",
  label: "Эффекты цели",
  icon: "fas fa-crosshairs",
  hint: "Реакции на активные эффекты цели, перехватывающие броски атакующего (по образцу боевых стилей).",
  screens: [
    {
      key: "main",
      label: "Настройки",
      fields: [
        {
          setting: "effectsEnabled",
          type: "boolean",
          label: "Авто-крит по беспомощной цели вплотную",
          hint:
            "Любая атака, попавшая по Парализованной / Без сознания / Окаменевшей цели, " +
            "становится критической, если атакующий в 5 футах от неё (RAW, PHB).",
        },
      ],
    },
  ],
});

Hooks.once("init", () => {
  try {
    game.settings.register("gm-hub", "effectsEnabled", {
      name: "Эффекты цели: реакции на броски",
      hint:
        "Автоматически применять реакции на активные эффекты цели (сейчас: авто-крит по " +
        "парализованной/без сознания/окаменевшей цели вплотную) к броскам атакующего.",
      scope: "world",
      config: true,
      type: Boolean,
      default: true,
      onChange: (v) => {
        enabled = !!v;
        LOG(`настройка изменена → ${enabled}`);
      },
    });
  } catch (err) {
    console.warn("gm-hub/effects | не удалось зарегистрировать настройку:", err);
  }
});
