// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "tokens"  v1.0.0
//
//  Обратимая подмена ВНЕШНОСТИ токена (картинка + размер + имя).
//  Статы актора НЕ трогаются — это не dnd5e transformInto,
//  а «косметический полиморф» с гарантированным откатом.
//
//  Как устроен откат: перед подменой оригинальные поля
//  (texture.src, texture.scaleX/Y, width, height, name, ring)
//  складываются во флаг flags["gm-hub"].shapechange.original.
//  revert() читает флаг и восстанавливает всё одним update.
//  Флаг переживает перезагрузку мира — откат сработает и завтра.
//
//  Все методы — gm-операции: игрок не имеет прав писать в чужой
//  TokenDocument. Ядро само отроутит вызов игрока через
//  executeAsGM, макросу об этом думать не надо.
//
//  Использование:
//    const T = game.modules.get("gm-hub").api.mod("tokens");
//
//    await T.shapechange(tokenUuid, {
//      img: "worlds/x/gm-hub-images/wolf-123.jpg",
//      width: 1, height: 1, name: "Волк", scale: 1
//    });                                  // → boolean
//    await T.revert(tokenUuid);           // → boolean
//    await T.isChanged(tokenUuid);        // → boolean
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const LOG = (...a) => console.log("gm-hub/tokens |", ...a);
const SCOPE = "gm-hub";
const KEY   = "shapechange";

async function resolveToken(tokenUuid) {
  const doc = await foundry.utils.fromUuid(tokenUuid);
  if (!doc) return null;
  // Token (placeable) → .document; TokenDocument → сам
  return doc.document ?? doc;
}

GMHub.register({
  name: "tokens",

  gm: {
    // Подменить внешность. Повторный вызов на уже превращённом
    // токене НЕ перетирает сохранённый оригинал — можно
    // превращаться из формы в форму и вернуться к исходной.
    shapechange: async (tokenUuid, opts = {}) => {
      try {
        const td = await resolveToken(tokenUuid);
        if (!td) { console.warn("gm-hub/tokens | токен не найден:", tokenUuid); return false; }

        const { img, width, height, name, scale } = opts;
        if (!img) { console.warn("gm-hub/tokens | shapechange без img"); return false; }

        const existing = td.getFlag(SCOPE, KEY);
        const original = existing?.original ?? {
          "texture.src":    td.texture?.src ?? null,
          "texture.scaleX": td.texture?.scaleX ?? 1,
          "texture.scaleY": td.texture?.scaleY ?? 1,
          width:            td.width,
          height:           td.height,
          name:             td.name,
          "ring.enabled":   td.ring?.enabled ?? false,
        };

        const changes = {
          "texture.src": img,
          // dynamic token ring поверх чужой картинки выглядит дико —
          // гасим на время превращения, при откате вернём.
          "ring.enabled": false,
          [`flags.${SCOPE}.${KEY}`]: {
            original,
            appliedAt: Date.now(),
            by: game.user.id,
            form: name ?? null,
          },
        };
        if (Number.isFinite(width))  changes.width  = width;
        if (Number.isFinite(height)) changes.height = height;
        if (Number.isFinite(scale)) {
          changes["texture.scaleX"] = scale;
          changes["texture.scaleY"] = scale;
        }
        if (name) changes.name = name;

        await td.update(changes);
        LOG(`превращён: ${original.name} → ${name ?? "(без имени)"}`);
        return true;
      } catch (e) {
        console.error("gm-hub/tokens | shapechange:", e);
        return false;
      }
    },

    // Вернуть исходный облик. Идемпотентно: если токен не был
    // превращён — вернёт false и ничего не сломает.
    revert: async (tokenUuid) => {
      try {
        const td = await resolveToken(tokenUuid);
        if (!td) { console.warn("gm-hub/tokens | токен не найден:", tokenUuid); return false; }

        const data = td.getFlag(SCOPE, KEY);
        if (!data?.original) { LOG("revert: токен не превращён —", td.name); return false; }

        const changes = { ...data.original, [`flags.${SCOPE}.-=${KEY}`]: null };
        await td.update(changes);
        LOG(`возвращён облик: ${data.original.name}`);
        return true;
      } catch (e) {
        console.error("gm-hub/tokens | revert:", e);
        return false;
      }
    },

    // Общий update токена — на случай, если макросу нужно что-то ещё.
    // options (необязательно) — в update(): animation, свои метки модулей (flight.jump, bg3-hud)
    updateToken: async (tokenUuid, changes, options = {}) => {
      try {
        const td = await resolveToken(tokenUuid);
        if (!td) return false;
        await td.update(changes ?? {}, { ...(options ?? {}) });   // контекст — всегда новый объект
        return true;
      } catch (e) {
        console.error("gm-hub/tokens | updateToken:", e);
        return false;
      }
    },
  },

  local: {
    // Проверка состояния — читать флаги игрок может сам, сокет не нужен.
    isChanged: async (tokenUuid) => {
      const td = await resolveToken(tokenUuid);
      return !!td?.getFlag(SCOPE, KEY)?.original;
    },

    getOriginal: async (tokenUuid) => {
      const td = await resolveToken(tokenUuid);
      return td?.getFlag(SCOPE, KEY)?.original ?? null;
    },
  },

  onReady: () => LOG("готов."),
});

// ══════════════════════════════════════════════════════════
//  Обработчик карточки подтверждения Полиморфа.
//  Живёт ЗДЕСЬ, а не в макросе: хук должен быть зарегистрирован
//  у ГМа всегда, а не только когда ГМ сам запускал макрос.
//  Макрос лишь создаёт ChatMessage с флагом "polymorph".
// ══════════════════════════════════════════════════════════
const PFLAG = "polymorph";
const ANIM    = "jb2a.magic_signs.circle.02.transmutation.loop.purple";
const ANIM_FB = "jb2a.magic_signs.circle.02.abjuration.loop.purple";

function replaceBlock(html, re, repl) { return html.replace(re, repl); }

Hooks.on("renderChatMessageHTML", (message, element) => {
  const html = $(element);
  const data = message.flags?.[PFLAG];
  if (!data) return;

  // Игроки видят карточку без органов управления (whisper и так
  // ограничивает, но подстрахуемся — вдруг ГМ раскроет сообщение).
  if (!game.user.isGM) {
    html.find(".polymorph-buttons, .polymorph-revert").remove();
    return;
  }

  const api = () => game.modules.get("gm-hub").api;

  // ── Разрешить ────────────────────────────────────────────
  html.find(".polymorph-approve").on("click", async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Скачиваю…';

    const Img = api().mod("images");
    const Tok = api().mod("tokens");

    // 1) картинка → на сервер мира (обход CORS)
    const path = await Img.saveToWorld(data.image.url, data.form.name);
    if (!path) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fas fa-check"></i> Разрешить';
      return ui.notifications.error("Polymorph: не удалось скачать картинку. См. F12.");
    }

    // 2) подмена облика
    const ok = await Tok.shapechange(data.targetUuid, {
      img: path,
      width: data.form.size,
      height: data.form.size,
      name: data.form.name,
      scale: data.form.scale,
    });
    if (!ok) {
      btn.disabled = false;
      btn.innerHTML = '<i class="fas fa-check"></i> Разрешить';
      return ui.notifications.error("Polymorph: не удалось изменить токен.");
    }

    // 3) анимация (опционально)
    try {
      if (game.modules.get("sequencer")?.active) {
        const td = await foundry.utils.fromUuid(data.targetUuid);
        const tok = td?.object;
        if (tok) {
          const file = Sequencer.Database.entryExists(ANIM) ? ANIM : ANIM_FB;
          await new Sequence()
            .effect().file(file).atLocation(tok)
            .scaleToObject(2).fadeIn(400).fadeOut(600).duration(2000)
            .play();
        }
      }
    } catch (e) { console.warn("gm-hub/tokens | анимация Polymorph:", e); }

    // 4) карточка → состояние «превращён» + кнопка отката
    await message.update({
      content: replaceBlock(message.content,
        /<div class="polymorph-buttons"[\s\S]*?<\/div>/,
        `<p style="color:#6ac06a;font-size:11px;margin:4px 0">
           <i class="fas fa-check"></i> Одобрено — ${data.targetName} превращён.</p>
         <button class="polymorph-revert" style="width:100%">
           <i class="fas fa-undo"></i> Вернуть облик</button>`),
      [`flags.${PFLAG}.status`]: "applied",
      [`flags.${PFLAG}.storedPath`]: path,
    });

    ChatMessage.create({ flags:{"gm-hub":{notice:true}},
      content: `<p><b>${data.targetName}</b> превращается в <b>${data.form.name}</b>!</p>`,
      speaker: { alias: "Превращение" },
    });
  });

  // ── Отказать ─────────────────────────────────────────────
  html.find(".polymorph-deny").on("click", async () => {
    await message.update({
      content: replaceBlock(message.content,
        /<div class="polymorph-buttons"[\s\S]*?<\/div>/,
        `<p style="color:#c06a6a;font-size:11px;margin:4px 0">
           <i class="fas fa-times"></i> Мастер отклонил превращение.</p>`),
      [`flags.${PFLAG}.status`]: "denied",
    });
    ui.notifications.info("Polymorph: отклонено.");
  });

  // ── Вернуть облик ────────────────────────────────────────
  html.find(".polymorph-revert").on("click", async (ev) => {
    ev.currentTarget.disabled = true;
    const ok = await api().mod("tokens").revert(data.targetUuid);
    if (!ok) {
      ev.currentTarget.disabled = false;
      return ui.notifications.warn("Polymorph: токен уже в исходном облике.");
    }
    await message.update({
      content: replaceBlock(message.content,
        /<button class="polymorph-revert"[\s\S]*?<\/button>/,
        `<p style="opacity:.7;font-size:11px;margin:4px 0">
           <i class="fas fa-undo"></i> Облик возвращён.</p>`),
      [`flags.${PFLAG}.status`]: "reverted",
    });
    ChatMessage.create({ flags:{"gm-hub":{notice:true}},
      content: `<p><b>${data.targetName}</b> возвращается в исходный облик.</p>`,
      speaker: { alias: "Превращение" },
    });
  });
});
