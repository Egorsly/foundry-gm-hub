// Midi-QOL passes a fresh marker clone before saving it. Leave its ID, counters,
// statuses and expiry intact so BG3 HUD and Midi-QOL can still track it.
const scope = "gm-hub";
const key = "hideMidiActionIcons";

Hooks.once("init", () => {
  game.settings.register(scope, key, {
    name: "Скрывать значки потраченных действий Midi-QOL",
    hint: "Скрывает на токенах значки бонусного действия и реакции. Учёт в Midi-QOL и BG3 HUD сохраняется. Действует на новые отметки.",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });

  function hideMarker(_actor, effect) {
    if (!game.settings.get(scope, key) || !effect?.updateSource) return;
    effect.updateSource({ showIcon: CONST.ACTIVE_EFFECT_SHOW_ICON?.NEVER ?? 0 });
  }

  Hooks.on("midi-qol.preSetBonusActionUsed", hideMarker);
  Hooks.on("midi-qol.preSetReactionUsed", hideMarker);
});
