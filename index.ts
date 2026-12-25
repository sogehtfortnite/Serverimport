/*
 * ServerBackupImport for Endcord Mobile
 * Imports an endcord-server-backup v1 JSON attached to a Discord message.
 *
 * Usage:
 * 1. Upload the .json backup as a normal Discord attachment in the destination server.
 * 2. Long-press that message.
 * 3. Choose "Import server backup".
 *
 * Additive only: never deletes existing channels or roles.
 */

import { tx } from "@core/i18n";
import { definePlugin } from "../api";
import { addMessageAction, api, botMessage, describeError } from "../hooks";

type BackupRole = {
    id: string;
    name: string;
    permissions: string;
    position: number;
    color?: number;
    hoist?: boolean;
    mentionable?: boolean;
    managed?: boolean;
};

type BackupOverwrite = {
    id: string;
    type: number;
    allow: string;
    deny: string;
};

type BackupChannel = {
    id: string;
    name: string;
    type: number;
    parent_id: string | null;
    position: number;
    permission_overwrites?: BackupOverwrite[];
    topic?: string | null;
    bitrate?: number;
    user_limit?: number;
    nsfw?: boolean;
    rate_limit_per_user?: number;
};

type ServerBackup = {
    format: "endcord-server-backup";
    version: number;
    guild: { id: string; name: string };
    roles: BackupRole[];
    channels: BackupChannel[];
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function parseBackup(raw: string): ServerBackup {
    const data = JSON.parse(raw);

    if (data?.format !== "endcord-server-backup" || data?.version !== 1)
        throw new Error("Unbekanntes Backup-Format oder nicht unterstützte Version.");

    if (!data.guild?.id || !Array.isArray(data.roles) || !Array.isArray(data.channels))
        throw new Error("Das Backup ist unvollständig.");

    if (data.roles.length > 250 || data.channels.length > 500)
        throw new Error("Sicherheitslimit überschritten (max. 250 Rollen und 500 Kanäle).");

    return data as ServerBackup;
}

function isJsonAttachment(attachment: any): boolean {
    const name = String(attachment?.filename ?? attachment?.name ?? "").toLowerCase();
    const contentType = String(attachment?.content_type ?? attachment?.contentType ?? "").toLowerCase();
    return name.endsWith(".json") || contentType.includes("json");
}

async function readBackupAttachment(attachment: any): Promise<ServerBackup> {
    const url = attachment?.url ?? attachment?.proxy_url;
    if (typeof url !== "string" || !url.startsWith("https://"))
        throw new Error("Der Dateilink ist ungültig.");

    const response = await fetch(url);
    if (!response.ok) throw new Error(`Download fehlgeschlagen (HTTP ${response.status}).`);

    const raw = await response.text();
    if (raw.length > 5_000_000) throw new Error("Die Backup-Datei ist größer als 5 MB.");

    return parseBackup(raw);
}

async function restore(
    targetGuildId: string,
    backup: ServerBackup,
    report: (message: string) => void
) {
    const roleMap = new Map<string, string>([[backup.guild.id, targetGuildId]]);
    const channelMap = new Map<string, string>();
    const errors: string[] = [];
    let rolesCreated = 0;
    let channelsCreated = 0;

    // @everyone is the target guild itself; managed roles are controlled by Discord.
    const roles = backup.roles
        .filter(role => role.id !== backup.guild.id && !role.managed)
        .sort((a, b) => a.position - b.position);

    for (const role of roles) {
        try {
            const created = await api("post", `/guilds/${targetGuildId}/roles`, {
                name: role.name,
                permissions: role.permissions,
                color: role.color ?? 0,
                hoist: !!role.hoist,
                mentionable: !!role.mentionable
            });

            if (created?.id) {
                roleMap.set(role.id, created.id);
                rolesCreated++;
            } else {
                errors.push(`Rolle „${role.name}“: Discord hat keine neue ID zurückgegeben.`);
            }
        } catch (error) {
            errors.push(`Rolle „${role.name}“: ${describeError(error)}`);
        }
        report(`Rollen: ${rolesCreated}/${roles.length}`);
        await sleep(500);
    }

    // Only reposition roles created by this import.
    const rolePositions = roles
        .map(role => ({ id: roleMap.get(role.id), position: role.position }))
        .filter((entry): entry is { id: string; position: number } => !!entry.id);

    if (rolePositions.length) {
        try {
            await api("patch", `/guilds/${targetGuildId}/roles`, rolePositions);
        } catch (error) {
            errors.push(`Rollen-Reihenfolge: ${describeError(error)}`);
        }
    }

    const supported = backup.channels.filter(channel =>
        channel.type === 4 || channel.type === 0 || channel.type === 2
    );
    const categories = supported.filter(channel => channel.type === 4)
        .sort((a, b) => a.position - b.position);
    const ordinary = supported.filter(channel => channel.type !== 4)
        .sort((a, b) => a.position - b.position);

    for (const channel of [...categories, ...ordinary]) {
        const overwrites = (channel.permission_overwrites ?? []).flatMap(overwrite => {
            // Member-specific overwrites refer to source-server members, so skip them.
            if (overwrite.type !== 0) return [];

            const mappedRoleId = roleMap.get(overwrite.id);
            if (!mappedRoleId) return [];

            return [{
                id: mappedRoleId,
                type: 0,
                allow: overwrite.allow,
                deny: overwrite.deny
            }];
        });

        const body: Record<string, any> = {
            name: channel.name,
            type: channel.type,
            position: channel.position,
            permission_overwrites: overwrites
        };

        if (channel.parent_id) {
            const newParentId = channelMap.get(channel.parent_id);
            if (newParentId) body.parent_id = newParentId;
        }

        if (channel.type === 0) {
            if (channel.topic) body.topic = channel.topic;
            if (channel.nsfw) body.nsfw = true;
            if (channel.rate_limit_per_user) body.rate_limit_per_user = channel.rate_limit_per_user;
        }

        if (channel.type === 2) {
            if (channel.bitrate) body.bitrate = channel.bitrate;
            if (channel.user_limit) body.user_limit = channel.user_limit;
        }

        try {
            const created = await api("post", `/guilds/${targetGuildId}/channels`, body);
            if (created?.id) {
                channelMap.set(channel.id, created.id);
                channelsCreated++;
            } else {
                errors.push(`Kanal „${channel.name}“: Discord hat keine neue ID zurückgegeben.`);
            }
        } catch (error) {
            errors.push(`Kanal „${channel.name}“: ${describeError(error)}`);
        }

        report(`Kanäle: ${channelsCreated}/${supported.length}`);
        await sleep(500);
    }

    // Reposition only channels created by this import.
    const channelPositions = [...channelMap.entries()].map(([sourceId, newId]) => ({
        id: newId,
        position: backup.channels.find(channel => channel.id === sourceId)?.position ?? 0
    }));

    if (channelPositions.length) {
        try {
            await api("patch", `/guilds/${targetGuildId}/channels`, channelPositions);
        } catch (error) {
            errors.push(`Kanal-Reihenfolge: ${describeError(error)}`);
        }
    }

    return { rolesCreated, channelsCreated, errors };
}

export default definePlugin({
    id: "endcord.server-backup-import",
    name: "ServerBackupImport",
    description: tx("Import an Endcord server backup from a JSON file attached to a message"),
    icon: "ServerIcon",
    tags: ["Servers", "Tools"],

    start({ cleanup }) {
        cleanup(addMessageAction({
            key: "server-backup-import",
            label: () => "Import server backup",
            icon: "DownloadIcon",
            visible: (message, channel) =>
                !!channel?.guild_id &&
                Array.isArray(message?.attachments) &&
                message.attachments.some(isJsonAttachment),
            onPress: async (message, channel) => {
                const guildId = channel?.guild_id;
                if (!guildId) return;

                const attachment = message.attachments.find(isJsonAttachment);
                if (!attachment) return;

                botMessage(channel.id, "Server-Backup wird geprüft …");

                try {
                    const backup = await readBackupAttachment(attachment);
                    const categories = backup.channels.filter(c => c.type === 4).length;
                    const textChannels = backup.channels.filter(c => c.type === 0).length;
                    const voiceChannels = backup.channels.filter(c => c.type === 2).length;

                    botMessage(
                        channel.id,
                        `Import startet: „${backup.guild.name}“ — ` +
                        `${backup.roles.filter(r => r.id !== backup.guild.id && !r.managed).length} Rollen, ` +
                        `${categories} Kategorien, ${textChannels} Textkanäle, ${voiceChannels} Sprachkanäle. ` +
                        `Vorhandene Inhalte werden nicht gelöscht.`
                    );

                    const result = await restore(guildId, backup, status => {
                        botMessage(channel.id, status);
                    });

                    botMessage(
                        channel.id,
                        `Import beendet: ${result.rolesCreated} Rollen und ` +
                        `${result.channelsCreated} Kanäle erstellt. Fehler: ${result.errors.length}.` +
                        (result.errors.length ? `\n${result.errors.slice(0, 8).join("\n")}` : "")
                    );
                } catch (error) {
                    botMessage(channel.id, `Import fehlgeschlagen: ${describeError(error)}`);
                }
            }
        }));
    }
});
