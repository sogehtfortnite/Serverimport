/*
 * ServerBackupImport for Endcord Mobile
 * Native Endcord plugin: imports an endcord-server-backup JSON attachment
 * from the message long-press menu. It never deletes existing server content.
 */

import { t, tx } from "@core/i18n";
import { definePlugin } from "../api";
import { addMessageAction, api, botMessage, describeError } from "../hooks";

const BACKUP_FORMAT = "endcord-server-backup";

function isRecord(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

function attachmentFromMessage(message) {
    const attachments = Array.isArray(message?.attachments) ? message.attachments : [];
    return attachments.find((file) =>
        typeof file?.url === "string" &&
        typeof file?.filename === "string" &&
        file.filename.toLowerCase().endsWith(".json")
    );
}

async function readBackup(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not download backup (${response.status})`);
    const data = await response.json();
    if (!isRecord(data) || data.format !== BACKUP_FORMAT || data.version !== 1) {
        throw new Error("This is not a supported Endcord server backup (format/version mismatch).");
    }
    if (!isRecord(data.guild) || !Array.isArray(data.roles) || !Array.isArray(data.channels)) {
        throw new Error("The backup is missing its guild, roles or channels data.");
    }
    return data;
}

function cleanRole(role) {
    return {
        name: String(role.name ?? "Imported role").slice(0, 100),
        permissions: String(role.permissions ?? "0"),
        color: Number(role.color ?? 0),
        hoist: !!role.hoist,
        mentionable: !!role.mentionable,
    };
}

function cleanChannel(channel, parentId, overwrites) {
    const body = {
        name: String(channel.name ?? "imported-channel").slice(0, 100),
        type: Number(channel.type),
    };
    if (parentId) body.parent_id = parentId;
    if (Number.isInteger(channel.position)) body.position = channel.position;
    if (typeof channel.topic === "string") body.topic = channel.topic;
    if (typeof channel.nsfw === "boolean") body.nsfw = channel.nsfw;
    if (Number.isInteger(channel.rate_limit_per_user)) body.rate_limit_per_user = channel.rate_limit_per_user;
    if (Number.isInteger(channel.bitrate)) body.bitrate = channel.bitrate;
    if (Number.isInteger(channel.user_limit)) body.user_limit = channel.user_limit;
    if (Array.isArray(overwrites) && overwrites.length) body.permission_overwrites = overwrites;
    return body;
}

async function importBackup(backup, targetGuildId, channelId) {
    const sourceRoles = backup.roles;
    const sourceChannels = backup.channels;
    const roleIdMap = new Map();
    const everyoneSource = sourceRoles.find(role => role?.name === "@everyone");
    if (everyoneSource?.id) roleIdMap.set(String(everyoneSource.id), targetGuildId);

    // Create ordinary roles first. Managed roles and @everyone cannot be recreated.
    const roles = sourceRoles
         .filter(role => isRecord(role) && role.name !== "@everyone" && !role.managed)
        .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0));

    let rolesCreated = 0;
    for (const role of roles) {
        const created = await api("post", `/guilds/${targetGuildId}/roles`, cleanRole(role));
        if (role.id && created?.id) roleIdMap.set(String(role.id), String(created.id));
        rolesCreated++;
    }

    // Permission overwrites for server members cannot be mapped safely; role overwrites can.
    const mapOverwrites = (channel) => {
        const input = Array.isArray(channel.permission_overwrites) ? channel.permission_overwrites : [];
        return input.flatMap((overwrite) => {
            if (!isRecord(overwrite) || overwrite.type === 1) return [];
            const mappedId = roleIdMap.get(String(overwrite.id));
            if (!mappedId) return [];
            return [{
                id: mappedId,
                type: 0,
                allow: String(overwrite.allow ?? "0"),
                deny: String(overwrite.deny ?? "0"),
            }];
        });
    };

    // Categories first so child channels can point to their newly-created parent.
    const categories = sourceChannels.filter(channel => Number(channel?.type) === 4);
    const others = sourceChannels.filter(channel => Number(channel?.type) !== 4);
    const channelIdMap = new Map();
    let channelsCreated = 0;

    for (const source of [...categories, ...others]) {
        if (!isRecord(source)) continue;
        const type = Number(source.type);
        // Import categories, text channels and voice channels only.
        if (![0, 2, 4].includes(type)) continue;
        const parentId = source.parent_id ? channelIdMap.get(String(source.parent_id)) : undefined;
        const created = await api("post", `/guilds/${targetGuildId}/channels`, cleanChannel(source, parentId, mapOverwrites(source)));
        if (source.id && created?.id) channelIdMap.set(String(source.id), String(created.id));
        channelsCreated++;
    }

    botMessage(channelId, `Server backup imported. Created ${rolesCreated} roles and ${channelsCreated} channels/categories. Existing content was not deleted. Member-specific permission overwrites and managed roles were skipped.`);
}

export default definePlugin({
    id: "endcord.server-backup-import",
    name: "ServerBackupImport",
    description: tx("Import an Endcord server backup from a JSON message attachment"),
    icon: "DownloadIcon",
    tags: ["Servers", "Utility"],
    start({ cleanup }) {
        cleanup(addMessageAction({
            key: "server-backup-import",
            icon: "DownloadIcon",
            label: () => t("Import server backup"),
            visible: message => !!attachmentFromMessage(message),
            onPress: async (message, channel) => {
                const attachment = attachmentFromMessage(message);
                const guildId = channel?.guild_id ?? message?.guild_id;
                const replyChannelId = channel?.id ?? message?.channel_id;
                if (!attachment || !guildId || !replyChannelId) {
                    if (replyChannelId) botMessage(replyChannelId, t("Choose a JSON backup attachment in a server channel."));
                    return;
                }
                try {
                    botMessage(replyChannelId, t("Reading server backup…"));
                    const backup = await readBackup(attachment.url);
                    await importBackup(backup, String(guildId), String(replyChannelId));
                } catch (error) {
                    botMessage(replyChannelId, t("Server backup import failed: {error}", { error: describeError(error) }));
                }
            },
        }));
    },
});
