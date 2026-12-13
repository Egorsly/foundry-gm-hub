// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "sound"
//  Порт play-sound-to-player: звук ОДНОМУ выбранному игроку.
//
//  Отличие от lights: здесь целевой исполнитель — не GM, а
//  конкретный игрок. Используем executeForUsers ядра нельзя
//  напрямую (invoke роутит только на GM), поэтому подмодуль
//  регистрирует собственные socket-обработчики через тот же
//  socketlib-канал модуля — но объявляет их как gm-методы с
//  ретрансляцией: GM (или сам вызывающий) шлёт executeForUsers.
//
//  Использование:
//    const hub = game.modules.get("gm-hub").api;
//    const S = hub.mod("sound");
//
//    await S.send(userId, "sounds/effect.ogg", 0.8);
//    await S.send(userId, "sounds/amb.ogg", 0.5, { loop: true, id: "amb1" });
//    await S.stop(userId, "amb1");   // конкретный
//    await S.stop(userId);           // все
//    S.prompt();                     // диалог выбора (локально)
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const LOG = (...a) => console.log("gm-hub/sound |", ...a);

// ─── локальный реестр играющих звуков этого клиента ───────
const activeSounds = new Map(); // id -> Sound

// исполняется У АДРЕСАТА (регистрируем как gm-метод + внутренний
// executeForUsers: см. _deliver / _stopLocal ниже)
async function playLocal({ src, volume = 0.8, loop = false, id = null }) {
  try {
    const snd = await foundry.audio.AudioHelper.play(
      { src, volume, loop }, false /* не транслировать другим */
    );
    if (id) {
      // остановить старый с тем же id
      const old = activeSounds.get(id);
      if (old) try { old.stop(); } catch {}
      activeSounds.set(id, snd);
    }
    return true;
  } catch (e) {
    console.warn("gm-hub/sound | не удалось проиграть:", src, e);
    return false;
  }
}

function stopLocal({ id = null }) {
  if (id) {
    const snd = activeSounds.get(id);
    if (snd) { try { snd.stop(); } catch {} activeSounds.delete(id); }
    return true;
  }
  for (const snd of activeSounds.values()) { try { snd.stop(); } catch {} }
  activeSounds.clear();
  return true;
}

// Доставка конкретному пользователю через socketlib самого ядра.
// gm-метод "sound._deliver" исполняется на GM, который ретранслирует
// executeForUsers([userId]); если адресат = вызывающий — просто локально.
GMHub.register({
  name: "sound",

  gm: {
    // приходят на GM → пересылаются адресату
    _deliver: async (userId, payload) => {
      if (userId === game.user.id) return playLocal(payload);
      const socket = GMHub.getSocket();
      return socket.executeForUsers("sound.__play", [userId], payload);
    },
    _stop: async (userId, payload) => {
      if (userId === game.user.id) return stopLocal(payload);
      const socket = GMHub.getSocket();
      return socket.executeForUsers("sound.__stop", [userId], payload);
    },
  },

  local: {
    // публичные удобные методы
    send: async (userId, src, volume = 0.8, { loop = false, id = null } = {}) => {
      if (!userId || !src) return false;
      if (userId === game.user.id) return playLocal({ src, volume, loop, id });
      return GMHub.invoke("sound._deliver", userId, { src, volume, loop, id });
    },

    stop: async (userId, id = null) => {
      if (!userId) return false;
      if (userId === game.user.id) return stopLocal({ id });
      return GMHub.invoke("sound._stop", userId, { id });
    },

    // диалог: игрок, файл, громкость, loop
    prompt: async () => {
      const users = game.users.filter(u => u.active);
      const options = users.map(u => `<option value="${u.id}">${u.name}</option>`).join("");
      const res = await foundry.appv1.api.Dialog.wait({
        title: "Звук игроку",
        content: `
          <div class="form-group"><label>Игрок:</label>
            <select id="snd-user" style="width:100%">${options}</select></div>
          <div class="form-group"><label>Файл:</label>
            <div style="display:flex;gap:4px;">
              <input id="snd-src" type="text" style="flex:1" placeholder="sounds/effect.ogg">
              <button type="button" id="snd-browse" title="Обзор"><i class="fas fa-folder-open"></i></button>
            </div></div>
          <div class="form-group"><label>Громкость (0–1):</label>
            <input id="snd-vol" type="number" min="0" max="1" step="0.05" value="0.8"></div>
          <div class="form-group"><label><input id="snd-loop" type="checkbox"> Loop</label></div>
          <div class="form-group"><label>ID (для стопа loop):</label>
            <input id="snd-id" type="text" placeholder="напр. amb1"></div>
        `,
        buttons: {
          play: {
            icon: '<i class="fas fa-play"></i>', label: "Воспроизвести",
            callback: (html) => ({
              userId: html.find("#snd-user").val(),
              src: html.find("#snd-src").val(),
              volume: Number(html.find("#snd-vol").val()) || 0.8,
              loop: html.find("#snd-loop").prop("checked"),
              id: html.find("#snd-id").val() || null,
            })
          },
          stop: {
            icon: '<i class="fas fa-stop"></i>', label: "Стоп (все у игрока)",
            callback: (html) => ({ stopAll: true, userId: html.find("#snd-user").val() })
          },
          cancel: { label: "Отмена", callback: () => null }
        },
        default: "play",
        render: (html) => {
          html.find("#snd-browse").on("click", () => {
            new foundry.applications.apps.FilePicker.implementation({
              type: "audio",
              callback: (path) => html.find("#snd-src").val(path)
            }).render(true);
          });
        },
        close: () => null
      }, { width: 420 });

      if (!res) return;
      const S = GMHub.mod("sound");
      if (res.stopAll) return S.stop(res.userId);
      if (!res.src) return ui.notifications.warn("Укажите файл.");
      return S.send(res.userId, res.src, res.volume, { loop: res.loop, id: res.id });
    },
  },

  onReady: () => {
    // регистрируем приёмники доставки на КАЖДОМ клиенте
    try {
      const socket = GMHub.getSocket();
      socket.register("sound.__play", playLocal);
      socket.register("sound.__stop", stopLocal);
      LOG("готов (приёмники __play/__stop зарегистрированы).");
    } catch (e) {
      console.error("gm-hub/sound | не удалось зарегистрировать приёмники:", e);
    }
  },
});

// ─── Кнопка на панели инструментов (только GM) ────────────
Hooks.on("getSceneControlButtons", (controls) => {
  if (!game.user.isGM) return;
  const tokenControls = controls.tokens;
  if (!tokenControls) return;
  const tool = {
    order: Object.keys(tokenControls.tools).length,
    name: "gm-hub-sound",
    title: "Звук игроку",
    icon: "fas fa-volume-up",
    button: true,
    onChange: () => GMHub.mod("sound")?.prompt(),
  };
  tokenControls.tools[tool.name] = tool;
});
