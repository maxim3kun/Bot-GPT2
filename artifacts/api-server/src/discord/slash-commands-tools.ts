// Commandes slash outils : Shazam, dictionnaire, QR code, écho, Pokédex.
import { SlashCommandBuilder } from "discord.js";

export const TOOL_SLASH_COMMANDS = [
  // ── Shazam ────────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("shazam")
    .setDescription("Identify the song currently playing in the voice channel")
    .setDescriptionLocalizations({
      fr: "Identifier la chanson en cours de lecture dans le salon vocal",
      "es-ES": "Identificar la canción que suena en el canal de voz",
    })
    .toJSON(),

  // ── Define (Dictionary) ───────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("define")
    .setDescription("Look up the definition of an English word")
    .setDescriptionLocalizations({
      fr: "Chercher la définition d'un mot anglais",
      "es-ES": "Buscar la definición de una palabra en inglés",
    })
    .addStringOption(opt =>
      opt.setName("word")
        .setDescription("The word to define")
        .setDescriptionLocalizations({
          fr: "Le mot à définir",
          "es-ES": "La palabra a definir",
        })
        .setRequired(true),
    )
    .toJSON(),

  // ── QR Code ───────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("qr")
    .setDescription("Create a QR code from text, or read a QR code from an attached image")
    .setDescriptionLocalizations({
      fr: "Créer un QR code ou lire un QR code depuis une image jointe",
      "es-ES": "Crear un código QR o leer uno desde una imagen adjunta",
    })
    .addStringOption(opt =>
      opt.setName("text")
        .setDescription("Text or URL to encode into a QR code")
        .setDescriptionLocalizations({
          fr: "Texte ou URL à encoder en QR code",
          "es-ES": "Texto o URL a codificar en código QR",
        })
        .setRequired(false),
    )
    .addAttachmentOption(opt =>
      opt.setName("image")
        .setDescription("Image containing a QR code to read")
        .setDescriptionLocalizations({
          fr: "Image contenant un QR code à lire",
          "es-ES": "Imagen con un código QR para leer",
        })
        .setRequired(false),
    )
    .toJSON(),

  // ── Echo ──────────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("echo")
    .setDescription("Toggle echo mode — repeats all messages in the channel (max 8). Use again to stop.")
    .setDescriptionLocalizations({
      fr: "Active/désactive l'écho — répète tous les messages du salon (max 8). Réutilise pour arrêter.",
      "es-ES": "Activa/desactiva el eco — repite todos los mensajes del canal (máx 8). Úsalo de nuevo para parar.",
    })
    .toJSON(),

  // ── Pokédex ───────────────────────────────────────────────────────────────
  new SlashCommandBuilder()
    .setName("pokemon")
    .setDescription("Look up a Pokémon in the Pokédex")
    .setDescriptionLocalizations({
      fr: "Consulter un Pokémon dans le Pokédex",
      "es-ES": "Buscar un Pokémon en la Pokédex",
    })
    .addStringOption(opt =>
      opt.setName("name")
        .setDescription("Pokémon name or number (e.g. pikachu or 25)")
        .setDescriptionLocalizations({
          fr: "Nom ou numéro du Pokémon (ex: pikachu ou 25)",
          "es-ES": "Nombre o número del Pokémon (ej: pikachu o 25)",
        })
        .setRequired(true),
    )
    .toJSON(),
] as const;
