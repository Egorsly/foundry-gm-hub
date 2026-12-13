// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "actors"
//  Порт player-actor-bridge: операции над чужими акторами
//  от имени игрока (временные ПЗ, эффекты, произвольный update).
//
//  Роутинг делает ядро: GM выполняет сам, игрок → executeAsGM.
//
//  Использование:
//    const hub = game.modules.get("gm-hub").api;
//    const A = hub.mod("actors");
//
//    await A.setTempHP(actorUuid, 7);          // → boolean
//    await A.deleteEffects(actorUuid, [ids]);  // → число снятых
//    await A.updateActor(actorUuid, changes);  // → boolean
//    await A.createEffects(actorUuid, [data]); // → массив id созданных
//    await A.updateItem(itemUuid, changes);    // → boolean (заряды чужого предмета)
//
//  ⚠ Whitelist операций НЕТ: updateActor пишет любые поля. Для домашнего
//  стола это осознанно — ГМ доверяет игрокам. Нужен контроль — заводить
//  именованные операции (как setTempHP), а не расширять updateActor.
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const LOG = (...a) => console.log("gm-hub/actors |", ...a);

// uuid → Actor (учитывает Token-uuid)
async function resolveActor(actorUuid) {
  const doc = await foundry.utils.fromUuid(actorUuid);
  if (!doc) return null;
  return doc.actor ?? doc; // TokenDocument → .actor, Actor → сам
}

GMHub.register({
  name: "actors",

  gm: {
    setTempHP: async (actorUuid, value) => {
      const a = await resolveActor(actorUuid);
      if (!a) { console.warn("gm-hub/actors | setTempHP: актор не найден:", actorUuid); return false; }
      await a.update({ "system.attributes.hp.temp": value });
      LOG(`setTempHP → ${a.name} = ${value}`);
      return true;
    },

    deleteEffects: async (actorUuid, effectIds) => {
      const a = await resolveActor(actorUuid);
      if (!a) { console.warn("gm-hub/actors | deleteEffects: актор не найден:", actorUuid); return 0; }
      const ids = (effectIds ?? []).filter(id => a.effects.get(id));
      if (ids.length) await a.deleteEmbeddedDocuments("ActiveEffect", ids);
      LOG(`deleteEffects → ${a.name}, снято ${ids.length}`);
      return ids.length;
    },

    updateActor: async (actorUuid, changes) => {
      const a = await resolveActor(actorUuid);
      if (!a) { console.warn("gm-hub/actors | updateActor: актор не найден:", actorUuid); return false; }
      await a.update(changes);
      LOG(`updateActor → ${a.name}`, changes);
      return true;
    },

    updateItem: async (itemUuid, changes) => {
      const it = await foundry.utils.fromUuid(itemUuid);
      if (!it || it.documentName !== "Item") { console.warn("gm-hub/actors | updateItem: предмет не найден:", itemUuid); return false; }
      await it.update(changes);
      LOG(`updateItem → ${it.parent?.name ?? "?"} / ${it.name}`, changes);
      return true;
    },

    createEffects: async (actorUuid, effectsData) => {
      const a = await resolveActor(actorUuid);
      if (!a) { console.warn("gm-hub/actors | createEffects: актор не найден:", actorUuid); return []; }
      const docs = await a.createEmbeddedDocuments("ActiveEffect", effectsData ?? []);
      LOG(`createEffects → ${a.name}, создано ${docs.length}`);
      return docs.map(d => d.id);
    },
  },

  onReady: () => LOG("готов."),
});
