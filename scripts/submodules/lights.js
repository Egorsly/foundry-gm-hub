// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "lights"
//  Порт player-light-bridge: свет/тьма на сцене от имени игрока.
//
//  Все сценозависимые методы принимают sceneId (обязателен со
//  стороны игрока: GM может смотреть другую сцену!).
//
//  Использование:
//    const hub = game.modules.get("gm-hub").api;
//    const L = hub.mod("lights");
//
//    const id = await L.create({ ...AmbientLightData, __tag, __sceneId });
//    await L.update(id, { "config.dim": 20 }, sceneId);
//    await L.remove(id, sceneId);
//    await L.removeByTag(tag, sceneId);
//    L и локально:  await L.findByTag(tag)   // текущая сцена клиента
//    await L.playAnim({ file, x, y, size, name, opacity, below });
//    await L.endAnim(name);
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const FLAG_SCOPE = "gm-hub";
const LOG = (...a) => console.log("gm-hub/lights |", ...a);

function getScene(sceneId) {
  return (sceneId && game.scenes.get(sceneId)) || canvas.scene;
}

GMHub.register({
  name: "lights",

  gm: {
    // config: данные AmbientLight + служебные __tag, __sceneId
    create: async (config) => {
      const { __tag, __sceneId, ...data } = config ?? {};
      const scene = getScene(__sceneId);
      if (!scene) return null;

      if (__tag) {
        data.flags = foundry.utils.mergeObject(data.flags ?? {}, {
          [FLAG_SCOPE]: { lightTag: __tag }
        });
      }
      const [doc] = await scene.createEmbeddedDocuments("AmbientLight", [data]);
      LOG(`свет создан id=${doc?.id} tag=${__tag ?? "—"} scene=${scene.id}`);
      return doc?.id ?? null;
    },

    update: async (id, changes, sceneId) => {
      const scene = getScene(sceneId);
      const light = scene?.lights.get(id);
      if (!light) return false;
      await light.update(changes);
      return true;
    },

    remove: async (id, sceneId) => {
      const scene = getScene(sceneId);
      if (!scene?.lights.get(id)) return false;
      await scene.deleteEmbeddedDocuments("AmbientLight", [id]);
      return true;
    },

    removeByTag: async (tag, sceneId) => {
      const scene = getScene(sceneId);
      if (!scene) return 0;
      const ids = scene.lights
        .filter(l => l.flags?.[FLAG_SCOPE]?.lightTag === tag)
        .map(l => l.id);
      if (ids.length) await scene.deleteEmbeddedDocuments("AmbientLight", ids);
      LOG(`removeByTag "${tag}": удалено ${ids.length}`);
      return ids.length;
    },

    // persist-анимация Sequencer на GM (видна всем)
    playAnim: async ({ file, x, y, size, name, opacity = 0.85, below = true }) => {
      if (typeof Sequence === "undefined") return null;
      try {
        let seq = new Sequence().effect()
          .name(name).file(file).atLocation({ x, y })
          .size(size).fadeIn(400).fadeOut(600)
          .opacity(opacity).persist();
        if (below) seq = seq.belowTokens();
        await seq.play();
        return name;
      } catch (e) {
        console.warn("gm-hub/lights | playAnim не сработал:", e);
        return null;
      }
    },

    endAnim: async (name) => {
      if (typeof Sequencer === "undefined") return;
      await Sequencer.EffectManager.endEffects({ name });
    },
  },

  local: {
    // синхронный поиск на ТЕКУЩЕЙ сцене вызывающего клиента
    findByTag: (tag) =>
      canvas.scene?.lights.filter(l => l.flags?.[FLAG_SCOPE]?.lightTag === tag) ?? [],
  },

  onReady: () => LOG("готов."),
});
