import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import type {
  ChatInputCommandInteraction,
  Client,
  Interaction,
  ModalSubmitInteraction,
} from "discord.js";
import { getPool } from "../src/db/postgres.js";
import { handleVc } from "../src/commands/user/vc.js";
import {
  registerInteractionCreate,
  resolveVoiceContext,
} from "../src/events/interactionCreate.js";
import { canManageRoom } from "../src/services/PermissionService.js";
import { commands } from "../src/commands/definitions.js";

process.env.DATABASE_URL = "postgresql://unused:unused@localhost/unused";
const previousOwner = process.env.BOT_OWNER;
const ownerId = "850726663289700373";
afterEach(() => {
  mock.restoreAll();
  if (previousOwner === undefined) delete process.env.BOT_OWNER;
  else process.env.BOT_OWNER = previousOwner;
});

function fixture(userId = ownerId) {
  process.env.BOT_OWNER = ownerId;
  const replies: unknown[] = [];
  const renamed: string[] = [];
  const room = {
    voiceChannelId: "123456789012345678",
    guildId: "guild",
    textChannelId: "text",
    ownerId: "room-owner",
  };
  const channel = {
    id: room.voiceChannelId,
    isVoiceBased: () => true,
    setName: async (name: string) => {
      renamed.push(name);
    },
  };
  const guild = { id: "guild", channels: { fetch: async () => channel } };
  const member = {
    id: userId,
    user: { id: userId },
    voice: { channel: null, channelId: null },
  };
  mock.method(getPool(), "query", async (sql: string) => ({
    rows: sql.includes("guild_config") ? [{ guildId: "guild" }] : [room],
  }));
  return { room, renamed, replies, channel, guild, member };
}

test("configured bot owner can rename another managed room without joining or claiming it", async () => {
  const { room, renamed, replies, channel, guild, member } = fixture();
  const interaction = {
    guildId: "guild",
    guild,
    member,
    options: {
      getSubcommand: () => "rename",
      getChannel: () => channel,
      getString: () => "Updated room",
    },
    reply: async (payload: unknown) => {
      replies.push(payload);
    },
  } as unknown as ChatInputCommandInteraction;
  await handleVc(interaction);
  assert.deepEqual(renamed, ["Updated room"]);
  assert.equal(room.ownerId, "room-owner");
  assert.equal(replies.length, 1);
});

test("ordinary users cannot use the remote channel override", async () => {
  const { renamed, replies, channel, guild, member } = fixture("ordinary-user");
  await handleVc({
    guildId: "guild",
    guild,
    member,
    options: { getSubcommand: () => "rename", getChannel: () => channel },
    reply: async (payload: unknown) => {
      replies.push(payload);
    },
  } as unknown as ChatInputCommandInteraction);
  assert.deepEqual(renamed, []);
  assert.match(JSON.stringify(replies), /Only a configured bot owner/);
  assert.equal(canManageRoom("ordinary-user", "room-owner"), false);
  assert.equal(canManageRoom("room-owner", "room-owner"), true);
});

test("bot owner modal edits the selected panel room while outside voice", async () => {
  const { room, renamed, guild, member } = fixture();
  let handler: (interaction: Interaction) => Promise<void>;
  registerInteractionCreate({
    on: (_event: string, callback: typeof handler) => {
      handler = callback;
    },
  } as unknown as Client);
  const interaction = {
    guildId: "guild",
    guild,
    member,
    channelId: "text",
    customId: `vc:rename:modal:${room.voiceChannelId}`,
    isChatInputCommand: () => false,
    isButton: () => false,
    isModalSubmit: () => true,
    fields: { getTextInputValue: () => "Owner override" },
    deferReply: async () => {},
    editReply: async () => {},
  } as unknown as ModalSubmitInteraction;
  await handler!(interaction);
  assert.deepEqual(renamed, ["Owner override"]);
});

test("a stale modal cannot change a different room after a normal user moves", async () => {
  const { room, guild, member, replies } = fixture("room-owner");
  member.voice.channelId = "another-room" as never;
  const interaction = {
    guildId: "guild",
    guild,
    member,
    channelId: "text",
    reply: async (payload: unknown) => {
      replies.push(payload);
    },
  } as unknown as ModalSubmitInteraction;
  assert.equal(
    await resolveVoiceContext(interaction, room.voiceChannelId),
    null,
  );
  assert.match(JSON.stringify(replies), /Join the room/);
});

test("all vc commands expose an optional voice channel target", () => {
  const command = commands.find((item) => item.name === "vc")!;
  for (const subcommand of command.options ?? []) {
    assert.ok("options" in subcommand);
    const channel = subcommand.options?.find(
      (option) => option.name === "channel",
    );
    assert.equal(channel?.required, false);
    assert.equal(channel?.type, 7);
  }
});

test("normal room owners can still rename the room they occupy", async () => {
  const { renamed, channel, guild, member } = fixture("room-owner");
  member.voice.channel = channel as never;
  member.voice.channelId = channel.id as never;
  await handleVc({
    guildId: "guild",
    guild,
    member,
    options: {
      getSubcommand: () => "rename",
      getChannel: () => null,
      getString: () => "Normal owner",
    },
    reply: async () => {},
  } as unknown as ChatInputCommandInteraction);
  assert.deepEqual(renamed, ["Normal owner"]);
});
