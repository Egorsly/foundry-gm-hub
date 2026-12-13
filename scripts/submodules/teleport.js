// ══════════════════════════════════════════════════════════
//  GM Hub — подмодуль "teleport"  v1.0.1
//
//  Две GM-операции, нужные любому телепорту с попутчиками
//  (Dimension Door, Misty Step на союзника, Thunder Step…):
//
//    confirm(opts)  — показать Мастеру диалог Да/Нет и вернуть ответ.
//                     Игрок ждёт ответа через socketlib; по таймауту → null.
//    place(jobs)    — мгновенно (animate:false) переставить/скрыть токены,
//                     на которые у игрока нет прав. Группирует по сцене,
//                     чтобы все токены двигались одним update.
//
//  Использование:
//    const TP = game.modules.get("gm-hub").api.mod("teleport");
//
//    const ok = await TP.confirm({
//      title: "Дверь измерений", content: "<p>…</p>", timeoutMs: 60000
//    });                                   // → true | false | null (таймаут)
//
//    await TP.place([
//      { uuid: tokenUuid, changes: { alpha: 0 } },
//      { uuid: tokenUuid, changes: { x, y, alpha: 1 }, context: { animate: false } }
//    ]);                                   // → число обновлённых токенов
//
//  Без context по умолчанию используется { animate: false } —
//  это телепорт, а не ходьба.
// ══════════════════════════════════════════════════════════

import GMHub from "../core.js";

const LOG = (...a) => console.log("gm-hub/teleport |", ...a);

GMHub.register({
  name: "teleport",

  gm: {
    confirm: async ({
      title = "Подтверждение",
      content = "",
      yes = "Разрешить",
      no = "Отказать",
      timeoutMs = 60000,
    } = {}) => {
      return new Promise((resolve) => {
        let done = false;
        const finish = (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v); };

        const dlg = new foundry.appv1.api.Dialog({
          title,
          content,
          buttons: {
            yes: { icon: '<i class="fas fa-check"></i>', label: yes, callback: () => finish(true) },
            no:  { icon: '<i class="fas fa-times"></i>', label: no,  callback: () => finish(false) },
          },
          default: "yes",
          close: () => finish(null),
        }, { width: 440 });

        const timer = setTimeout(() => {
          LOG("confirm: таймаут");
          try { dlg.close(); } catch {}
          finish(null);
        }, timeoutMs);

        dlg.render(true);
        try { foundry.audio.AudioHelper.play({ src: "sounds/notify.wav", volume: 0.6 }, false); } catch {}
      });
    },

    place: async (jobs) => {
      const byScene = new Map(); // sceneId → { scene, updates, context }
      for (const job of jobs ?? []) {
        const doc = await foundry.utils.fromUuid(job.uuid);
        if (!doc || doc.documentName !== "Token") {
          console.warn("gm-hub/teleport | place: токен не найден:", job.uuid);
          continue;
        }
        const scene = doc.parent;
        const ctxKey = scene.id + "|" + JSON.stringify(job.context ?? {});
        if (!byScene.has(ctxKey)) {
          // копия: контекст update() мутируется Foundry, делить его нельзя
          byScene.set(ctxKey, { scene, updates: [], context: { ...(job.context ?? { animate: false }) } });
        }
        byScene.get(ctxKey).updates.push({ _id: doc.id, ...(job.changes ?? {}) });
      }

      let n = 0;
      for (const { scene, updates, context } of byScene.values()) {
        await scene.updateEmbeddedDocuments("Token", updates, context);
        n += updates.length;
      }
      LOG(`place → ${n} токен(ов)`);
      return n;
    },
  },

  onReady: () => LOG("готов."),
});