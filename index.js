(() => {
  const PLUGIN_NAME = "ServerBackupImport";
  const MAX_BACKUP_BYTES = 5 * 1024 * 1024;
  const MAX_ROLES = 250;
  const MAX_CHANNELS = 500;
  const REQUEST_DELAY_MS = 400;

  let unpatchGuildMenu = null;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function log(message, error) {
    try {
      vendetta.logger?.[error ? "error" : "log"]?.(`${PLUGIN_NAME}: ${message}`);
    } catch (_) {}
  }

  function toast(message) {
    try {
      vendetta.ui.toasts.showToast(String(message));
    } catch (error) {
      log(`Toast unavailable: ${String(error?.message || error)}`, true);
    }
  }

  function describeError(error) {
    if (typeof error === "string") return error;
    if (typeof error?.message === "string" && error.message) return error.message;
    const body = error?.body ?? error?.response?.body;
    if (typeof body?.message === "string") return body.message;
    if (body) {
      try { return JSON.stringify(body); } catch (_) {}
    }
    const status = error?.status ?? error?.response?.status;
    if (status) return `HTTP ${status}`;
    try {
      const json = JSON.stringify(error);
      if (json && json !== "{}") return json;
    } catch (_) {}
    return String(error);
  }

  function metro() {
    return vendetta.metro;
  }

  function store(name) {
    try { return metro().findByStoreName(name); } catch (_) { return null; }
  }

  function httpModule() {
    const mod = metro().findByProps("getAPIBaseURL");
    if (!mod || typeof mod.get !== "function" || typeof mod.post !== "function" || typeof mod.patch !== "function") {
      throw new Error("Discord-HTTP-Modul nicht gefunden. Prüfe deine Endcord-Version.");
    }
    return mod;
  }

  function unwrap(response) {
    return response?.body ?? response?.data ?? response;
  }

  function parseBackup(raw) {
    let data;
    try { data = JSON.parse(raw); }
    catch (_) { throw new Error("Die angehängte Datei enthält kein gültiges JSON."); }

    if (data?.format !== "endcord-server-backup" || data?.version !== 1) {
      throw new Error("Unbekanntes Backup-Format. Erwartet wird endcord-server-backup Version 1.");
    }
    if (!data.guild?.id || !Array.isArray(data.roles) || !Array.isArray(data.channels)) {
      throw new Error("Das Backup ist unvollständig (Server-ID, Rollen oder Kanäle fehlen).");
    }
    if (data.roles.length > MAX_ROLES || data.channels.length > MAX_CHANNELS) {
      throw new Error(`Sicherheitslimit überschritten: höchstens ${MAX_ROLES} Rollen und ${MAX_CHANNELS} Kanäle.`);
    }
    return data;
  }

  function isJsonAttachment(attachment) {
    const filename = String(attachment?.filename ?? attachment?.name ?? "").toLowerCase();
    const contentType = String(attachment?.content_type ?? attachment?.contentType ?? "").toLowerCase();
    return filename.endsWith(".json") || contentType.includes("json");
  }

  async function getSelectedChannelForGuild(guildId) {
    const selected = store("SelectedChannelStore");
    const channelId = selected?.getChannelId?.();
    if (!channelId) throw new Error("Öffne zuerst den Kanal, in den du die Backup-JSON hochgeladen hast.");

    const channel = store("ChannelStore")?.getChannel?.(String(channelId));
    if (channel?.guild_id && String(channel.guild_id) !== String(guildId)) {
      throw new Error("Der aktuell geöffnete Kanal gehört nicht zu diesem Server. Öffne den Kanal mit der Backup-Datei.");
    }
    return String(channelId);
  }

  async function readLatestBackupAttachment(guildId) {
    const channelId = await getSelectedChannelForGuild(guildId);
    const response = await httpModule().get({
      url: `/channels/${channelId}/messages`,
      query: { limit: 50 },
    });
    const messages = unwrap(response);
    if (!Array.isArray(messages)) throw new Error("Discord hat keine Nachrichtenliste zurückgegeben.");

    let found = null;
    for (const message of messages) {
      const attachments = Array.isArray(message?.attachments) ? message.attachments : [];
      const candidate = attachments.find(isJsonAttachment);
      if (candidate) {
        found = candidate;
        break;
      }
    }
    if (!found) throw new Error("In den letzten 50 Nachrichten dieses Kanals wurde keine JSON-Datei gefunden.");

    const url = found.url ?? found.proxy_url;
    if (typeof url !== "string" || !url.startsWith("https://")) {
      throw new Error("Der Link zur Backup-Datei ist ungültig.");
    }

    const fileResponse = await fetch(url);
    if (!fileResponse.ok) throw new Error(`Backup-Download fehlgeschlagen (HTTP ${fileResponse.status}).`);
    const length = Number(fileResponse.headers?.get?.("content-length") || 0);
    if (length > MAX_BACKUP_BYTES) throw new Error("Die Backup-Datei ist größer als 5 MB.");
    const raw = await fileResponse.text();
    if (raw.length > MAX_BACKUP_BYTES) throw new Error("Die Backup-Datei ist größer als 5 MB.");
    return { backup: parseBackup(raw), channelId, filename: String(found.filename || "backup.json") };
  }

  async function apiRequest(method, url, body) {
    const options = { url };
    if (body !== undefined) options.body = body;
    return unwrap(await httpModule()[method](options));
  }

  async function restoreBackup(targetGuildId, backup) {
    const roleMap = new Map([[String(backup.guild.id), String(targetGuildId)]]);
    const channelMap = new Map();
    const errors = [];
    let rolesCreated = 0;
    let channelsCreated = 0;

    const roles = backup.roles
      .filter((role) => role?.id && String(role.id) !== String(backup.guild.id) && !role.managed)
      .sort((a, b) => Number(a.position || 0) - Number(b.position || 0));

    for (const role of roles) {
      try {
        const created = await apiRequest("post", `/guilds/${targetGuildId}/roles`, {
          name: String(role.name || "Imported role").slice(0, 100),
          permissions: String(role.permissions ?? "0"),
          color: Number(role.color || 0),
          hoist: Boolean(role.hoist),
          mentionable: Boolean(role.mentionable),
        });
        if (created?.id) {
          roleMap.set(String(role.id), String(created.id));
          rolesCreated++;
        } else {
          errors.push(`Rolle „${role.name || "?"}“: Discord hat keine ID zurückgegeben.`);
        }
      } catch (error) {
        errors.push(`Rolle „${role.name || "?"}“: ${describeError(error)}`);
      }
      await sleep(REQUEST_DELAY_MS);
    }

    const rolePositions = roles
      .map((role) => ({ id: roleMap.get(String(role.id)), position: Number(role.position || 0) }))
      .filter((entry) => Boolean(entry.id));
    if (rolePositions.length) {
      try { await apiRequest("patch", `/guilds/${targetGuildId}/roles`, rolePositions); }
      catch (error) { errors.push(`Rollen-Reihenfolge: ${describeError(error)}`); }
    }

    const supported = backup.channels.filter((channel) => [0, 2, 4].includes(Number(channel?.type)));
    const categories = supported.filter((channel) => Number(channel.type) === 4)
      .sort((a, b) => Number(a.position || 0) - Number(b.position || 0));
    const ordinary = supported.filter((channel) => Number(channel.type) !== 4)
      .sort((a, b) => Number(a.position || 0) - Number(b.position || 0));

    for (const channel of [...categories, ...ordinary]) {
      const overwrites = (Array.isArray(channel.permission_overwrites) ? channel.permission_overwrites : [])
        .flatMap((overwrite) => {
          // Member overwrites point to users on the source server and are intentionally skipped.
          if (Number(overwrite?.type) !== 0) return [];
          const mappedId = roleMap.get(String(overwrite.id));
          if (!mappedId) return [];
          return [{
            id: mappedId,
            type: 0,
            allow: String(overwrite.allow ?? "0"),
            deny: String(overwrite.deny ?? "0"),
          }];
        });

      const body = {
        name: String(channel.name || "imported-channel").slice(0, 100),
        type: Number(channel.type),
        position: Number(channel.position || 0),
        permission_overwrites: overwrites,
      };

      if (channel.parent_id) {
        const parentId = channelMap.get(String(channel.parent_id));
        if (parentId) body.parent_id = parentId;
      }
      if (Number(channel.type) === 0) {
        if (channel.topic != null) body.topic = String(channel.topic).slice(0, 1024);
        if (channel.nsfw != null) body.nsfw = Boolean(channel.nsfw);
        if (channel.rate_limit_per_user != null) body.rate_limit_per_user = Number(channel.rate_limit_per_user);
      }
      if (Number(channel.type) === 2) {
        if (channel.bitrate != null) body.bitrate = Number(channel.bitrate);
        if (channel.user_limit != null) body.user_limit = Number(channel.user_limit);
      }

      try {
        const created = await apiRequest("post", `/guilds/${targetGuildId}/channels`, body);
        if (created?.id) {
          channelMap.set(String(channel.id), String(created.id));
          channelsCreated++;
        } else {
          errors.push(`Kanal „${channel.name || "?"}“: Discord hat keine ID zurückgegeben.`);
        }
      } catch (error) {
        errors.push(`Kanal „${channel.name || "?"}“: ${describeError(error)}`);
      }
      await sleep(REQUEST_DELAY_MS);
    }

    const channelPositions = [...channelMap.entries()].map(([sourceId, newId]) => ({
      id: newId,
      position: Number(backup.channels.find((channel) => String(channel.id) === sourceId)?.position || 0),
    }));
    if (channelPositions.length) {
      try { await apiRequest("patch", `/guilds/${targetGuildId}/channels`, channelPositions); }
      catch (error) { errors.push(`Kanal-Reihenfolge: ${describeError(error)}`); }
    }

    return {
      rolesCreated,
      channelsCreated,
      categoriesInBackup: categories.length,
      textChannelsInBackup: supported.filter((channel) => Number(channel.type) === 0).length,
      voiceChannelsInBackup: supported.filter((channel) => Number(channel.type) === 2).length,
      skippedChannels: backup.channels.length - supported.length,
      errors,
    };
  }

  async function beginImport(targetGuildId, guildName) {
    try {
      toast("Server-Backup wird im aktuellen Kanal gesucht …");
      const { backup, channelId, filename } = await readLatestBackupAttachment(targetGuildId);
      const rolesToCreate = backup.roles.filter((role) => role?.id && String(role.id) !== String(backup.guild.id) && !role.managed).length;
      const categories = backup.channels.filter((channel) => Number(channel.type) === 4).length;
      const textChannels = backup.channels.filter((channel) => Number(channel.type) === 0).length;
      const voiceChannels = backup.channels.filter((channel) => Number(channel.type) === 2).length;

      vendetta.ui.alerts.showConfirmationAlert({
        title: "Server-Backup importieren?",
        content:
          `Datei: ${filename}\n` +
          `Quelle: ${backup.guild.name || "Unbekannter Server"}\n` +
          `Ziel: ${guildName || targetGuildId}\n\n` +
          `${rolesToCreate} Rollen, ${categories} Kategorien, ${textChannels} Textkanäle und ${voiceChannels} Sprachkanäle werden neu erstellt.\n\n` +
          `Vorhandene Rollen und Kanäle werden nicht gelöscht oder überschrieben. Mitgliederrechte werden ausgelassen. Namen können doppelt entstehen.`,
        confirmText: "Importieren",
        cancelText: "Abbrechen",
        onConfirm: async () => {
          try {
            toast("Import läuft. Bitte Endcord geöffnet lassen …");
            const result = await restoreBackup(String(targetGuildId), backup);
            let summary = `Fertig: ${result.rolesCreated} Rollen und ${result.channelsCreated} Kanäle erstellt.`;
            if (result.skippedChannels) summary += ` ${result.skippedChannels} nicht unterstützte Kanäle übersprungen.`;
            if (result.errors.length) {
              summary += ` ${result.errors.length} Fehler: ${result.errors.slice(0, 4).join(" | ")}`;
              if (result.errors.length > 4) summary += ` (+${result.errors.length - 4} weitere)`;
            }
            toast(summary);
            log(`Import completed in channel ${channelId}: ${summary}`);
          } catch (error) {
            toast(`Import fehlgeschlagen: ${describeError(error)}`);
            log(`Import failed: ${describeError(error)}`, true);
          }
        },
      });
    } catch (error) {
      toast(`Backup-Import: ${describeError(error)}`);
      log(`Could not prepare import: ${describeError(error)}`, true);
    }
  }

  function onLoad() {
    if (unpatchGuildMenu) return;
    try {
      const mod = metro().find((module) => module?.default?.name === "getGuildsBarGuildMenuItems");
      if (!mod?.default) {
        toast("ServerBackupImport: Server-Menü in dieser Discord-Version nicht gefunden.");
        log("Guild menu module was not found", true);
        return;
      }

      unpatchGuildMenu = vendetta.patcher.after("default", mod, (args, result) => {
        const rawGuild = args?.[0];
        const guildId = typeof rawGuild === "string" ? rawGuild : rawGuild?.id ?? rawGuild?.guildId;
        if (!guildId || !Array.isArray(result)) return result;
        const guild = store("GuildStore")?.getGuild?.(String(guildId));
        const guildName = guild?.name || "diesem Server";
        const item = {
          label: "Import server backup",
          action: () => { void beginImport(String(guildId), guildName); },
        };
        return [...result, item];
      });

      toast("ServerBackupImport geladen. Backup-Datei im Zielserver-Kanal hochladen, dann das Server-Icon gedrückt halten.");
      log("Plugin loaded");
    } catch (error) {
      toast(`ServerBackupImport konnte nicht starten: ${describeError(error)}`);
      log(`Startup failed: ${describeError(error)}`, true);
    }
  }

  function onUnload() {
    try { unpatchGuildMenu?.(); } catch (_) {}
    unpatchGuildMenu = null;
    log("Plugin unloaded");
  }

  function settings() {
    const React = metro().common.React;
    const RN = metro().common.ReactNative;
    const text = (value, style) => React.createElement(RN.Text, { style: { color: "#E4E5E9", fontSize: 14, lineHeight: 21, ...style } }, value);
    return React.createElement(
      RN.ScrollView,
      { contentContainerStyle: { padding: 18, gap: 12 } },
      text("ServerBackupImport", { fontSize: 20, fontWeight: "700" }),
      text("1. Öffne im Zielserver einen Textkanal und lade die endcord-server-backup-JSON als normalen Dateianhang hoch."),
      text("2. Halte links in der Serverleiste das Zielserver-Icon gedrückt."),
      text("3. Tippe auf „Import server backup“ und bestätige die Zusammenfassung."),
      text("Es wird die neueste JSON-Datei aus den letzten 50 Nachrichten des aktuell geöffneten Kanals verwendet."),
      text("Es werden nur Rollen, Kategorien, Textkanäle und Sprachkanäle ergänzt. Bestehende Inhalte werden nicht gelöscht. Mitgliederbezogene Berechtigungen werden ausgelassen."),
      text("Du benötigst auf dem Zielserver die passenden Verwaltungsrechte. Einzelne Discord-Aktionen können wegen Rollen-Hierarchie oder Serverlimits fehlschlagen.", { color: "#F0C674" }),
    );
  }

  return { onLoad, onUnload, settings };
})()
