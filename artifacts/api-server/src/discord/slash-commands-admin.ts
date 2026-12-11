// Commandes slash d'administration : bienvenue et messages planifiés.
import { SlashCommandBuilder } from "discord.js";

export const ADMIN_SLASH_COMMANDS_DEFINITIONS = [
  // ── Welcome (admin setup) ─────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("welcome")
    .setDescription("Configure the welcome channel for new members (admin only)")
    .setDescriptionLocalizations({
      fr: "Configurer le salon de bienvenue pour les nouveaux membres (admin seulement)",
      "es-ES": "Configurar el canal de bienvenida para nuevos miembros (solo admin)",
    })
    .addSubcommand(sub =>
      sub.setName("set")
        .setDescription("Set the welcome channel")
        .setDescriptionLocalizations({
          fr: "Définir le salon de bienvenue",
          "es-ES": "Establecer el canal de bienvenida",
        })
        .addChannelOption(opt =>
          opt.setName("channel")
            .setDescription("Channel where welcome messages will be sent")
            .setDescriptionLocalizations({
              fr: "Salon où les messages de bienvenue seront envoyés",
              "es-ES": "Canal donde se enviarán los mensajes de bienvenida",
            })
            .setRequired(true),
        ),
    )
    .addSubcommand(sub =>
      sub.setName("message")
        .setDescription("Set a custom welcome message ({user}, {server}, {count})")
        .setDescriptionLocalizations({
          fr: "Définir un message de bienvenue personnalisé ({user}, {server}, {count})",
          "es-ES": "Establecer un mensaje de bienvenida personalizado ({user}, {server}, {count})",
        })
        .addStringOption(opt =>
          opt.setName("text")
            .setDescription("Custom message text")
            .setDescriptionLocalizations({
              fr: "Texte du message personnalisé",
              "es-ES": "Texto del mensaje personalizado",
            })
            .setRequired(true),
        ),
    )
    .addSubcommand(sub =>
      sub.setName("clear")
        .setDescription("Reset the welcome message to default")
        .setDescriptionLocalizations({
          fr: "Remettre le message de bienvenue par défaut",
          "es-ES": "Restablecer el mensaje de bienvenida al predeterminado",
        }),
    )
    .addSubcommand(sub =>
      sub.setName("status")
        .setDescription("Show current welcome configuration")
        .setDescriptionLocalizations({
          fr: "Afficher la configuration actuelle de bienvenue",
          "es-ES": "Mostrar la configuración actual de bienvenida",
        }),
    )
    .toJSON(),

  // ── Schedule ──────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("schedule")
    .setDescription("Schedule messages to be sent at a specific time (UTC)")
    .setDescriptionLocalizations({
      fr: "Planifier des messages à envoyer à une heure précise (UTC)",
      "es-ES": "Programar mensajes para enviar a una hora específica (UTC)",
    })
    .addSubcommand(sub =>
      sub.setName("once")
        .setDescription("Schedule a message to send once at HH:MM UTC")
        .setDescriptionLocalizations({
          fr: "Planifier un message une seule fois à HH:MM UTC",
          "es-ES": "Programar un mensaje una sola vez a HH:MM UTC",
        })
        .addStringOption(opt =>
          opt.setName("time")
            .setDescription("Time in HH:MM (UTC) — e.g. 18:00")
            .setDescriptionLocalizations({
              fr: "Heure au format HH:MM (UTC) — ex: 18:00",
              "es-ES": "Hora en HH:MM (UTC) — ej: 18:00",
            })
            .setRequired(true),
        )
        .addChannelOption(opt =>
          opt.setName("channel")
            .setDescription("Channel to send the message in")
            .setDescriptionLocalizations({
              fr: "Salon où envoyer le message",
              "es-ES": "Canal donde enviar el mensaje",
            })
            .setRequired(true),
        )
        .addStringOption(opt =>
          opt.setName("message")
            .setDescription("The message to send")
            .setDescriptionLocalizations({
              fr: "Le message à envoyer",
              "es-ES": "El mensaje a enviar",
            })
            .setRequired(true),
        ),
    )
    .addSubcommand(sub =>
      sub.setName("daily")
        .setDescription("Schedule a message to repeat daily at HH:MM UTC")
        .setDescriptionLocalizations({
          fr: "Planifier un message récurrent chaque jour à HH:MM UTC",
          "es-ES": "Programar un mensaje para repetirse cada día a HH:MM UTC",
        })
        .addStringOption(opt =>
          opt.setName("time")
            .setDescription("Time in HH:MM (UTC) — e.g. 09:00")
            .setDescriptionLocalizations({
              fr: "Heure au format HH:MM (UTC) — ex: 09:00",
              "es-ES": "Hora en HH:MM (UTC) — ej: 09:00",
            })
            .setRequired(true),
        )
        .addChannelOption(opt =>
          opt.setName("channel")
            .setDescription("Channel to send the message in")
            .setDescriptionLocalizations({
              fr: "Salon où envoyer le message",
              "es-ES": "Canal donde enviar el mensaje",
            })
            .setRequired(true),
        )
        .addStringOption(opt =>
          opt.setName("message")
            .setDescription("The message to send")
            .setDescriptionLocalizations({
              fr: "Le message à envoyer",
              "es-ES": "El mensaje à envoyer",
            })
            .setRequired(true),
        ),
    )
    .addSubcommand(sub =>
      sub.setName("list")
        .setDescription("List all scheduled messages for this server")
        .setDescriptionLocalizations({
          fr: "Lister tous les messages planifiés de ce serveur",
          "es-ES": "Listar todos los mensajes programados de este servidor",
        }),
    )
    .addSubcommand(sub =>
      sub.setName("cancel")
        .setDescription("Cancel a scheduled message by ID")
        .setDescriptionLocalizations({
          fr: "Annuler un message planifié par son ID",
          "es-ES": "Cancelar un mensaje programado por su ID",
        })
        .addStringOption(opt =>
          opt.setName("id")
            .setDescription("Message ID (from /schedule list)")
            .setDescriptionLocalizations({
              fr: "ID du message (depuis /schedule list)",
              "es-ES": "ID del mensaje (desde /schedule list)",
            })
            .setRequired(true),
        ),
    )
    .toJSON(),
] as const;
