Owner: `packages/cortico-provider-astrbot/src/client.ts` (planned media bridge contract).

# AstrBot Media Bridge Design

## Goal

Carry images, image stickers, and voice messages across the Coopanion desktop bridge while preserving the existing shared AstrBot session and ordered event replies.

Coopanion transcribes speech locally and sends the recognized text to AstrBot. It does not upload the original recording. AstrBot image and audio replies are delivered to Coopanion: images appear in the desktop chat, and audio starts playing when its message arrives without displaying a transcript. Unicode Emoji are rendered as text. AstrBot image stickers are transferred as image attachments.

## Architecture

Keep media bytes outside the chat JSON. The authenticated bridge exposes a media upload operation and a short-lived media read operation. Chat events and replies carry ordered attachment descriptors that refer to those media objects. The bridge token protects both operations; remote URLs supplied by AstrBot components are not fetched by the plugin.

Coopanion uploads a desktop image before submitting its event, then references the uploaded media ID in that event. The plugin validates the ID, reads the bytes from its in-memory media store, and builds AstrBot `Image` components alongside the event text. A locally recognized voice event remains text-only.

When AstrBot sends a reply, the plugin captures `Image` and `Record` components, stores their bytes temporarily, and returns their IDs, MIME types, and order with the reply. The provider downloads each referenced object using the configured bridge token and writes its bytes into a Coopanion-owned in-memory media handoff service. Core supplies the same service to the AstrBot provider and desktop-pet World. The provider returns a `pet_say` call with text and opaque local media handles; the World reads those handles, records the bytes as event attachments, and renders image attachments in the chat page. Audio attachments have a player that starts automatically. The transcript of AstrBot audio is omitted.

The handoff service owns attachment handles, bytes, and expiry; it is in memory, bounded by the media limits, and clears its entries after five minutes or at shutdown. Core wires it to both extensions without changing Cortico's ProviderHost contract. The plugin translates AstrBot message components to bridge media objects; the provider translates bridge media objects to local handles; the desktop-pet World resolves handles into event attachments and renders them. The protocol does not expose the bridge listener outside its existing HTTPS route.

## Message Behavior

- Typed desktop text and locally recognized speech text are sent as text events.
- Images pasted into the desktop chat page are sent as image attachments with the same event.
- AstrBot text, Unicode Emoji, images, and audio retain their order in a reply.
- Known AstrBot `Face` components map to Unicode Emoji text. Image-based stickers use image attachments. Unsupported or unavailable `Face` data uses a readable placeholder.
- Coopanion displays received images and stickers in the chat page. Received audio is played automatically there and has playback controls. No audio transcript is shown.
- Image formats are PNG, JPEG, GIF, and WebP. Audio formats are WAV, MP3, Ogg, and WebM. Animated GIF and WebP remain image attachments.

## Limits and Failures

Media is held in memory only for a five-minute attachment lifetime. Reuse the existing per-image limit of 10 MiB, per-audio limit of 25 MiB, and 64 MiB aggregate media limit at the bridge and apply corresponding bounds to the local handoff service. The bridge and handoff service reject unsupported MIME types, invalid signatures, oversized files, expired IDs, and missing objects. Bridge requests without the token are rejected.

An event with an invalid desktop attachment is rejected before AstrBot dispatch. If AstrBot produces an unsupported or unreadable reply attachment, the bridge returns a visible placeholder for that item while preserving other text and media in order. A media download failure is reported in the corresponding chat entry; it does not trigger a duplicate chat request. Existing timeout behavior remains unchanged, and chat requests are not automatically retried.

## Compatibility and Security

Increment the bridge protocol version because event and reply schemas gain attachment descriptors. Deploy the plugin and Coopanion provider as a matched release; an older peer reports a clear protocol mismatch. Continue to use the dedicated HTTPS Bearer token and reject redirects for authenticated requests. Media reads use opaque, unguessable IDs and expire after five minutes. The plugin reads media only from AstrBot component file/base64 sources and never dereferences arbitrary HTTP URLs.

## Verification

- Plugin tests cover accepted and rejected image/audio bytes, limits, media expiry, authenticated media reads, ordered text/Emoji/image/audio capture, and construction of AstrBot input components.
- Provider tests cover media upload and download, event/reply attachment ordering, token handling, protocol mismatch, and failure propagation using local HTTP servers.
- Core and desktop-pet tests cover shared broker wiring, media handle expiry and limits, rendering image attachments, automatic audio playback, player controls, and readable fallback for unsupported media.
- An end-to-end local test sends a pasted image and recognized speech text to the bridge, then receives an AstrBot reply containing text, Emoji, image sticker, and voice. It verifies one ordered AstrBot event per input and confirms that received audio plays without a transcript.
- Deployment verification checks authenticated upload, chat, and media retrieval through HTTPS, and confirms existing health, WebUI, and text-only requests still work.
