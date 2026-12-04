/*
 * Every text the bot sends to a friend on Telegram, in one place.
 *
 * All messages are sent as Telegram HTML with link previews off (SEND_OPTIONS). Inserted
 * values must go through bold() or escapeHtml(), so a name can never break or inject markup.
 */

export const SEND_OPTIONS = { parse_mode: "HTML", link_preview_options: { is_disabled: true } } as const;

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const bold = (value: string) => `<b>${escapeHtml(value)}</b>`;

// ---------- /start ----------

/** First time this friend opens a valid link. */
export const welcome = (wearer: string) =>
  `${bold(wearer)} is trying to find you.

Share your live location here and their glasses will point the way:
1. Tap the paperclip
2. Tap Location
3. Tap Share My Live Location and pick how long

You can stop sharing anytime, or send /stop to disconnect. Your location is never saved. It is forgotten when you stop sharing.`;

export const alreadyConnected = (wearer: string) =>
  `You are already connected to ${bold(wearer)}. Share your live location here whenever you are ready: paperclip, Location, Share My Live Location.`;

/** /start without a link code. */
export const intro = () =>
  `This is Wya. It helps a friend wearing Even G2 smart glasses find you.

To use it, open the personal link your friend sent you. Nothing is shared until you choose to share it.

How it works: github.com/shrooms08/wya`;

export const linkNotValid = () => "This link is not valid anymore. Ask your friend to send you a new one.";

export const linkInUse = (wearer: string) => `This link is already in use. Ask ${bold(wearer)} for a new one.`;

// ---------- /help and /stop ----------

export const help = () =>
  `Wya in three steps:
1. Open the link your friend sent
2. Share your live location here
3. They follow the arrow to you

/stop disconnects you. Text you send here shows on their glasses. Photos and voice notes do not.`;

export const disconnected = (wearer: string) => `You are disconnected. ${bold(wearer)} can no longer see your location.`;

export const notConnected = () => "You are not connected to anyone.";

// ---------- Location ----------

/** First live location of a share. */
export const sharing = (wearer: string) =>
  `You are sharing with ${bold(wearer)}. Their glasses are pointing to you now.

You can send a short message here and it will show on their glasses.`;

export const oneTimePin = () =>
  `That was a one-time pin, which does not update as you move.

Please share live location instead: paperclip, Location, Share My Live Location.`;

/** Location from a chat that is not connected to anyone. */
export const unknownChat = () =>
  "I do not know who you are sharing with yet. Open the link you were sent and tap Start, then share your live location again.";

// ---------- Text and other content ----------

export const shownOnGlasses = (wearer: string) => `Shown on ${bold(wearer)}'s glasses.`;

export const onlyTextAndLocation = () => "Only text and live location reach the glasses.";

// ---------- From the wearer ----------

/** Preset replies. Free text is never accepted. */
export const REPLIES = {
  where_are_you: "Where are you? Share your live location: paperclip, Location, Share My Live Location.",
  on_my_way: "On my way",
  where_exactly: "Where exactly?",
  i_see_you: "I can see you",
} as const;

export const reply = (wearer: string, key: keyof typeof REPLIES) => `${bold(wearer)}: ${REPLIES[key]}`;

const CAN_STOP = "You are disconnected and can stop sharing your live location.";
export const wearerEndedLink = (wearer: string) => `${bold(wearer)} ended this link. ${CAN_STOP}`;
export const wearerMadeNewLink = (wearer: string) => `${bold(wearer)} made a new link. ${CAN_STOP}`;
export const wearerStoppedUsingWya = (wearer: string) => `${bold(wearer)} stopped using Wya. ${CAN_STOP}`;

// ---------- Telegram command menu ----------

export const COMMANDS = [
  { command: "help", description: "How Wya works" },
  { command: "stop", description: "Stop and disconnect" },
];
