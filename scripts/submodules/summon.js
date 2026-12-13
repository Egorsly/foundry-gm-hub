// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "summon"  v1.0.0
//
//  Создание и удаление токенов на сцене от имени ГМа.
//  Игрок не имеет прав ни на createEmbeddedDocuments("Token"),
//  ни на delete — поэтому весь призыв живёт здесь, а макросу
//  достаточно точки на карте.
//
//  Заменяет собой Foundry Summons / WarpGate: никаких внешних
//  зависимостей, только ядро хаба и socketlib.
//
//  Использование:
//    const S = game.modules.get("gm-hub").api.mod("summon");
//
//    const uuid = await S.spawn({
//      actorUuid: "Actor.vTuO8XDvM82auZ6c",
//      sceneId:   canvas.scene.id,          // ОБЯЗАТЕЛЬНО от игрока
//      x, y,                                // top-left в пикселях
//      tokenData: { name: "Огненная сфера", "texture.src": "...", light: {...} },
//      ownerUserId: game.user.id,           // кому отдать управление
//      flags: { world: { flamingSphere: { casterId } } }
//    });                                    // → uuid токена | null
//
//    await S.remove(uuid);                              // → boolean
//    await S.removeByFlag({ key: "flamingSphere",       // → сколько удалено
//                           match: { casterId },
//                           sceneId: canvas.scene.id });
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const PFX  = "gm-hub/summon |";
const LOG  = (...a) => console.log(PFX, ...a);
const WARN = (...a) => console.warn(PFX, ...a);
const ERR  = (...a) => console.error(PFX, ...a);

async function resolveTokenDoc(tokenUuid) {
  const d = await foundry.utils.fromUuid(tokenUuid).catch(() => null);
  const td = d?.document ?? d;
  return td?.documentName === "Token" ? td : null;
}

// Совпадение флага с образцом: все поля match должны сойтись.
function flagMatches(value, match) {
  if (!value) return false;
  if (!match) return true;
  return Object.entries(match).every(([k, v]) => value?.[k] === v);
}

GMHub.register({
  name: "summon",

  gm: {
    // Создать токен актора в точке (x, y) — координаты ЛЕВОГО ВЕРХНЕГО угла.
    // Возвращает uuid созданного токена или null.
    spawn: async ({
      actorUuid, sceneId = null, x = 0, y = 0,
      tokenData = {}, flags = null, ownerUserId = null, hidden = false
    } = {}) => {
      try {
        const scene = (sceneId && game.scenes.get(sceneId)) || canvas.scene;
        if (!scene) { WARN("spawn: сцена не найдена", sceneId); return null; }

        const src = await foundry.utils.fromUuid(actorUuid);
        const actor = src?.actor ?? src;
        if (actor?.documentName !== "Actor") { WARN("spawn: актор не найден", actorUuid); return null; }

        // Прототип токена актора — база; поверх кладём переданные поля.
        const proto = await actor.getTokenDocument({ x, y, hidden });
        const data = proto.toObject();
        foundry.utils.mergeObject(data, foundry.utils.expandObject(tokenData ?? {}));
        data.x = x; data.y = y; data.hidden = hidden;
        data.actorLink = false;                     // сфер может быть несколько
        if (flags) data.flags = foundry.utils.mergeObject(data.flags ?? {}, flags);

        const [created] = await scene.createEmbeddedDocuments("Token", [data]);
        if (!created) { WARN("spawn: токен не создан"); return null; }

        // Отдать управление вызвавшему игроку — иначе он не сдвинет призыв
        if (ownerUserId && created.actor) {
          await created.actor.update({
            [`ownership.${ownerUserId}`]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER
          }).catch(e => WARN("spawn: не удалось выдать права:", e));
        }

        LOG(`призван ${created.name} на «${scene.name}» (${Math.round(x)},${Math.round(y)})`);
        return created.uuid;
      } catch (e) { ERR("spawn:", e); return null; }
    },

    // Удалить токен по uuid.
    remove: async (tokenUuid) => {
      try {
        const td = await resolveTokenDoc(tokenUuid);
        if (!td) { LOG("remove: токен уже отсутствует —", tokenUuid); return true; }
        const name = td.name;
        await td.delete();
        LOG(`удалён ${name}`);
        return true;
      } catch (e) { ERR("remove:", e); return false; }
    },

    // Удалить все токены с флагом flags[scope][key], опционально
    // сверяя поля образца match. Без sceneId — по всем сценам.
    removeByFlag: async ({ scope = "world", key, match = null, sceneId = null } = {}) => {
      try {
        if (!key) { WARN("removeByFlag: не задан key"); return 0; }
        const scenes = sceneId ? [game.scenes.get(sceneId)].filter(Boolean) : game.scenes.contents;
        let count = 0;
        for (const scene of scenes) {
          const ids = scene.tokens
            .filter(t => flagMatches(t.flags?.[scope]?.[key], match))
            .map(t => t.id);
          if (!ids.length) continue;
          await scene.deleteEmbeddedDocuments("Token", ids);
          count += ids.length;
          LOG(`удалено ${ids.length} на «${scene.name}» по флагу ${scope}.${key}`);
        }
        return count;
      } catch (e) { ERR("removeByFlag:", e); return 0; }
    },

    // Общий update токена (спрятать, свет, флаги) — на случай,
    // когда удалять рано, а поправить надо.
    update: async (tokenUuid, changes = {}) => {
      try {
        const td = await resolveTokenDoc(tokenUuid);
        if (!td) return false;
        await td.update(changes);
        return true;
      } catch (e) { ERR("update:", e); return false; }
    },
  },

  local: {
    version: () => "1.0.0",
    // Найти «свои» призывы, не тревожа ГМа: чтение флагов игроку доступно.
    find: ({ scope = "world", key, match = null, sceneId = null } = {}) => {
      const scene = (sceneId && game.scenes.get(sceneId)) || canvas.scene;
      if (!scene || !key) return [];
      return scene.tokens
        .filter(t => flagMatches(t.flags?.[scope]?.[key], match))
        .map(t => ({ uuid: t.uuid, id: t.id, name: t.name }));
    },
  },

  onReady: () => LOG("готов."),
});
