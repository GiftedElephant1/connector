# Connector read and write capabilities

Connector exposes the supported operations below to your authorized AI connections. **Write support** means the app implements those specific changes through the platform's official API. It does not mean every feature in that platform's website is available, or that the connected account has already received every required permission. Use the action panel or ask your agent to call `list_actions` or `list_workspace_actions` for exact fields and limits.

Account verification reads your account details without publishing anything. A successful connection check alone does not prove that your account role, app approval, or subscription permits a write. Write operations require authorization for the intended content and target; Connector also requires confirmation and a unique request ID to prevent accidental repeat submissions.

## Platforms

| Connector | Supported writes | Access notes |
| --- | --- | --- |
| X (Twitter) | Publish posts, reply publicly, send direct messages. | Requires the requested post/DM write permissions and eligible X API access. |
| TikTok | Submit a video through Direct Post. | Requires `video.publish` approval and creator-selected publishing settings; processing and visibility restrictions apply. General comments and DMs are not provided by this integration. |
| Snapchat | Upload media and submit Public Profile Stories and Spotlight posts, including scheduled submissions. | Requires an allowlisted Public Profile API app, `snapchat-profile-api`, and permission to manage the profile. Media is uploaded when the action runs; Snapchat processing and moderation determine publication. Private Snaps and messaging are not supported. See [setup and limits](providers-snapchat.md). |
| LinkedIn | Publish member posts and write member comments/replies. With company access enabled, list managed company Pages, read their recent posts, and publish company text posts. | Member publishing requires `w_member_social`; member Social Actions approval still applies. Company access requires approved `rw_organization_admin`, `r_organization_social`, `w_organization_social`, a fresh grant, and an eligible Page role. Company actions require an explicit organization URN. |
| Reddit | Publish posts, reply to posts/comments, send/reply to legacy private messages. | Requires approved app access and `submit`/`privatemessages`. Reddit Chat is separate. |
| Pinterest | Publish Pins. | Requires `pins:write`, board access, and any required app approval. |
| WordPress.com | Publish posts and reply to comments. | Acts on the authorized site with the connected user's permissions. |
| Facebook | Publish Page posts and reply to comments/messages. | Requires Page permissions and any applicable Meta review; personal-profile publishing is not supported. |
| Instagram | Publish supported media containers and reply to comments/messages. | Requires an eligible professional account, a linked Facebook Page, and the relevant Meta permissions. |
| Threads | Publish posts and replies. | Requires content publishing and reply permissions. |
| YouTube | Upload videos and reply to comments. | Requires upload/comment permissions. Unaudited API projects can be limited to private videos. YouTube has no general DM API. |
| Meta Business Manager | Create campaigns, traffic ad sets, post creatives and ads; change status; upload conversions. | Requires approved advertising permissions and account roles. Creating a campaign does not guarantee ad delivery. |
| Google Ads | Create a paused Search campaign and budget; enable/pause campaigns; upload click conversions. | Requires `adwords`, a developer token, and appropriate account access. Ad groups, keywords and creatives still need to be configured in Google Ads. |
| LinkedIn Campaign Manager | Create campaigns, change campaign status, send conversions. | Requires `rw_ads`; conversions additionally require approved `rw_conversions` access and its setup option. |
| Microsoft Advertising | Create campaigns, change campaign status, send conversions. | Requires advertising management permission, a developer token, and account access. |
| TikTok Business Manager | Create campaigns, change campaign status, send conversions. | Requires approved Business API access and suitable advertiser permissions. |
| X Business / Ads | Create campaigns, change campaign status, send conversions. | Requires approved Ads API access and the configured advertising/conversion credentials. |
| Reddit Ads | Create campaigns, change campaign status, send conversions. | Requires `adsedit`; conversions use a separate Events Manager token. |
| Snapchat Ads | Create paused campaigns; change campaign status and daily budgets. | Separate `snapchat-marketing-api` authorization and advertising account access are required. Delivery also requires eligible ad squads, creatives, ads and billing. Campaign/spend reads are included; no creative or ad-squad builder is provided. |
| Google Analytics | Configure GA4 key events. | Requires `analytics.edit` and a suitable property role. This changes measurement configuration; it does not overwrite historical traffic or fabricate events. |
| Google Search Console | Submit and remove sitemap submissions. | Requires `webmasters` and suitable property access. This does not change search rankings, edit performance reports, or guarantee indexing. |
| Discord | Publish channel messages and reply as your configured bot. | The bot needs channel permissions and its separate bot token. Connecting a personal Discord identity does not authorize user-account messaging automation. |
| WhatsApp Business | Send messages, replies, and approved templates. | Requires Cloud API messaging permissions, an eligible business phone number, and compliance with messaging windows/template rules. Personal WhatsApp is not supported. |
| WordPress (your hosting provider) | Create and update blog posts and pages, including publishing. | The Application Password inherits the chosen WordPress user's role. Choose a role that can edit the intended content. |
| Mailchimp | Create email campaign drafts, replace draft content, send campaigns. | Requires a Marketing API key with the necessary account role and an eligible audience/sender. |
| Obsidian | Create, append to, and update Markdown notes. | Writes to the selected local vault; Obsidian Sync handles cloud synchronization. The PC's filesystem must allow writes. |

All advertising connectors can also read supported campaign/spend reports, and supported conversion uploads are separate actions. Campaign builders provide a subset of each advertising API, not every creative, targeting, budget, or campaign type. A returned creation ID does not mean a complete ad is serving.

## Google Workspace

Each Google account authorizes its selected apps independently. Each AI profile receives only the accounts and apps assigned to it. Sheets, Docs, Slides, Gmail, Drive, Meet, Chat, and Tasks expose `read-api`/`write-api` actions for supported official user API requests as well as the convenient actions below. All writes require confirmation and a request ID. Added scopes must be approved again for existing connections; an update does not silently grant more access.

| App | Supported writes | Access notes |
| --- | --- | --- |
| Sheets | Create spreadsheets; write cells or formulas; add/rename tabs; format cells; execute official Sheets batch updates. | Uses existing `spreadsheets` scope. `RAW` keeps text literal; `USER_ENTERED`/`write-formulas` evaluates formulas. |
| Docs | Create documents, append text, and use official document batch updates for editing/formatting. | Uses existing `documents` scope; account must have edit access to the document. |
| Slides | Create presentations/text slides and use official presentation batch updates for shapes, layouts, text, and supported media operations. | Uses existing `presentations` scope; Google file/media access limits apply. |
| Gmail | Create drafts/send email; use official user API operations for labels, messages, mailbox changes, and supported settings. | Expanded scopes need renewed consent. Settings that require domain-wide delegation are not supported by this user OAuth flow. |
| Drive | Create folders/text files; upload/replace binary files up to 20 MiB; convert Excel to Sheets; use official JSON operations for metadata, permissions, and supported Drive resources. | Expanded full `drive` scope needs renewed consent. Stored downloads up to 20 MiB and native document exports up to 10 MiB return base64 and SHA-256. File-sharing and download restrictions apply. |
| [Calendar](providers-workspace.md#google-calendar) | Create, edit and cancel events, invite guests and request automatic Meet links. | Check availability and read events with the same account. Requires `calendar.events` and `calendar.events.freebusy`. Guest notifications and Meet availability depend on Google. |
| Meet | Create meeting spaces/links; use supported official API operations for meeting settings and ending conferences. | Additional grants and account eligibility apply. This does not create Calendar invitations. |
| Chat | Send/edit/delete messages and use supported user API operations for spaces and memberships. | Additional grants, Chat API configuration, and resource access apply. App-only or administrator methods are not granted by ordinary user consent. |
| Tasks | Create/update/complete tasks; use official API operations for task lists, moving, deleting, and clearing tasks. | Uses existing `tasks` scope; due dates have no time of day. |
| Maps | **Places data is read-only.** | Searches public places and reads details using a billing project key. Places API does not write personal saved places, Timeline, or public reviews. |
| Voice | **Audit reports are read-only.** | Reads Voice activity through the administrator Reports API. It does not provide personal calls, SMS, voicemail management, or a messaging write scope. |

The fixed API actions expand coverage of each supported API, not every Google website feature. They do not bypass Google scopes, sharing roles, API configuration, subscription limits, or administrator policies. See [Workspace upgrade steps](providers-workspace.md#update-an-existing-connection-for-expanded-actions) and [API request examples](pipeline.md#expanded-workspace-api-actions).

Maps business listing management would require a separate Google Business Profile integration and approval. It is a different product from the connected Places API and is not enabled by granting a broader permission here. No unsupported write behavior is simulated.

## AI connections

Compatible MCP clients, including supported Claude, ChatGPT, Gemini Apps, and Cursor configurations, call Connector's authorized tools to perform these reads and writes. Grok Bot can use the equivalent authenticated HTTPS API from its cloud computer. There is no extra destination-side read-only switch on an AI grant. Standard platform tools must be included in its grant, and Workspace writes must use an assigned Google account/app profile. Any confirmation controls in the AI client's interface still apply. For Grok Bot, follow the [copied-message setup](ai-connections.md#grok-bot), supply the appropriate Connector key through its secure secret flow, and verify an actual authenticated read request before asking for writes. Its Bots share credentials on one cloud computer: Connector permissions apply per key and do not isolate Bots on that account.

Adding Gemini or Cursor authorizes another AI client; it does not reconnect your destination accounts. Gemini's custom app is added on its website and can then be used on web or mobile. Google's current eligibility requires US availability, English, age 18+, a personal Google Account, and Keep Activity on. Cursor uses its remote MCP connection, with an **Add to Cursor** button in Connector. Both use Connector's OAuth approval and the same existing platform/profile permissions. Follow their [AI connection instructions](ai-connections.md).

The optional Anthropic/OpenAI/xAI developer-key cards only verify API model access; they are not write destinations for the consumer chat accounts. You do not need these developer keys to use supported subscription clients through Connector's MCP connection.

## Upgrade an existing read-only authorization

An application update cannot silently expand a permission already granted by Google or another platform. Your existing connections remain saved when you update.

For an existing Google Analytics or Search Console connection:

1. Update Connector, then open its **Connections** page.
2. In your Google Cloud project's **Google Auth Platform → Data Access**, add `https://www.googleapis.com/auth/analytics.edit` for Analytics, or `https://www.googleapis.com/auth/webmasters` for Search Console. Analytics retains `analytics.readonly` for reports.
3. Open that connector's **View connection** panel, click **Update permissions**, and select the intended Google account.
4. Approve the requested read and write access. The Google account must also have the necessary role on the property.
5. Open the connector's actions, or ask your agent to list its actions, and choose the specific operation you intend to perform.

Updating permissions does not require resetting your shared Google client ID/secret or reconnecting your other Google services. **Disable and reset** is for clearing a mistaken setup; it is unnecessary for approving an added permission. Google's OAuth publishing, verification, and organization policies can still restrict the requested access. See [Google setup](providers-google.md) and [Workspace setup](providers-workspace.md).

Official references for the new writes and read-only boundaries: [GA4 key events](https://developers.google.com/analytics/devguides/config/admin/v1/rest/v1beta/properties.keyEvents), [Search Console sitemaps](https://developers.google.com/webmaster-tools/v1/sitemaps), [Maps Places](https://developers.google.com/maps/documentation/places/web-service/overview), and [Google Voice activity reports](https://developers.google.com/workspace/admin/reports/v1/appendix/activity/voice).
