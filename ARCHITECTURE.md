# ARCHITECTURE.md

Phase 1 + Phase 2A + Phase 2B architecture for Twiggy Genie. All dataset values come from `dataset/twiggy_genie_v1/` (see `DATASET_AUDIT.md`). No dataset fields are invented.

## Workspace layout

```
twiggy-genie/
├── 1797832421911-twiggy_genie_v1.zip   # untouched official ZIP
├── dataset/twiggy_genie_v1/            # extracted official files
├── DATASET_AUDIT.md                    # verified counts, allergens, injections
├── .env / .env.example                 # local secrets (gitignored) / template
├── package.json                        # npm workspaces: client, server
├── server/
│   ├── src/
│   │   ├── config.ts                   # env loading and typed constants
│   │   ├── app.ts                      # Express routes + /mcp router + error middleware
│   │   ├── index.ts                    # HTTP listener
│   │   ├── agent/
│   │   │   ├── orchestrator.ts         # Gemini tool loop, confirmation gates, cart sync
│   │   │   ├── gemini.ts               # official @google/genai SDK client + timeouts
│   │   │   ├── mcpGateway.ts           # HTTP MCP gateway bound to the bearer token
│   │   │   ├── toolDeclarations.ts     # function declarations for the 8 tools + clear_cart
│   │   │   ├── policy.ts               # deterministic tool policy + constraint parsing
│   │   │   ├── prompt.ts               # system instruction + untrusted-output boundary
│   │   │   ├── session.ts              # in-memory conversation/session store
│   │   │   └── errors.ts               # AgentError -> HTTP status mapping
│   │   ├── mcp/
│   │   │   ├── router.ts               # /mcp stateless Streamable HTTP transport + requireAuth
│   │   │   └── tools.ts                # 8 MCP tools bound to the authenticated user
│   │   ├── schemas.ts                  # Zod schemas for every input
│   │   ├── auth/
│   │   │   ├── password.ts             # scrypt hash + timing-safe verify
│   │   │   ├── tokens.ts               # HS256 bearer tokens + confirmation hashing
│   │   │   ├── service.ts              # user CRUD, eval user creation
│   │   │   └── middleware.ts           # requireAuth -> res.locals.user
│   │   ├── db/
│   │   │   ├── pool.ts                 # pg Pool, query helper, transactions
│   │   │   ├── migrate.ts              # versioned SQL migration runner
│   │   │   ├── seed.ts                 # idempotent JSON -> PostgreSQL upsert
│   │   │   ├── setup.ts                # migrate + seed CLI
│   │   │   ├── migrations/001_init.sql # full relational schema
│   │   │   └── types.ts                # row interfaces
│   │   ├── domain/
│   │   │   ├── guardrails.ts           # ApiError + diet/allergen/budget/open checks
│   │   │   ├── eta.ts                  # haversine travel + ETA
│   │   │   ├── cart.ts                 # cart reads/mutations + confirmation invalidation
│   │   │   ├── restaurants.ts          # search + menu with per-user allowed flags
│   │   │   └── orders.ts               # preview, confirmation, order, lifecycle simulator
│   │   └── test/                       # Vitest + supertest integration tests
│   └── vitest.config.ts
└── client/
    ├── src/
    │   ├── api.ts, types.ts, format.ts  # typed API client, schemas, display helpers
    │   ├── App.tsx, styles.css          # auth state, responsive layout, chat/cart/profile
    │   └── components/                  # AuthScreen, ChatPanel, ToolActivity, OrderPreviewCard, CartPanel, ProfilePanel
    └── src/test/app.test.tsx            # Vitest + Testing Library interaction tests
```

## Data model (`001_init.sql`)

| Table | Key columns | Constraints / indexes |
| --- | --- | --- |
| `users` | `id UUID PK`, `email UNIQUE`, `password_hash`, `name`, `address`, `city`, `diet`, `allergens TEXT[]`, `default_budget`, `is_eval_user` | CHECK `diet IN ('veg','jain','eggetarian','nonveg')`, `default_budget > 0` |
| `restaurants` | `id TEXT PK` (`R001`–`R120`), exact dataset fields | CHECK rating 0–5, price_band 1–4; indexes on city, cuisine, is_open, rating |
| `dishes` | `id TEXT PK` (`D0001`–`D3000`), `restaurant_id FK -> restaurants`, exact dataset fields | CHECK veg_type, spice_level 0–5, price > 0, prep_minutes > 0; indexes on restaurant_id, veg_type, GIN allergens |
| `carts` | `id UUID PK`, `user_id UUID UNIQUE FK -> users` | One cart per user; cascade delete on user delete |
| `cart_items` | `id UUID PK`, `cart_id FK -> carts`, `dish_id FK -> dishes`, `quantity` | `UNIQUE (cart_id, dish_id)`, quantity > 0, index on cart_id |
| `order_confirmations` | `id UUID PK`, `token_hash UNIQUE`, `user_id FK -> users`, `cart_fingerprint`, `total`, `requires_high_value_confirmation`, `expires_at`, `used_at` | Indexes on user_id, expires_at; hashes never store raw confirmation IDs |
| `orders` | `id UUID PK`, `user_id FK -> users`, `restaurant_id FK -> restaurants`, `status`, `total`, `delivery_address`, `eta_minutes`, `confirmation_id FK -> order_confirmations` | CHECK status in 6 lifecycle values; indexes on user_id, status, placed_at |
| `order_items` | `id UUID PK`, `order_id FK -> orders`, `dish_id FK -> dishes`, `quantity`, `unit_price`, `name`, `veg_type`, `allergens` | Snapshot fields keep order history stable; index on order_id |
| `schema_migrations` | `filename PK`, `applied_at` | Tracks applied SQL files |

Seeding uses `jsonb_array_elements` + `ON CONFLICT (id) DO UPDATE` inside a single transaction, so repeat runs are duplicate-free and keep the 120 / 3,000 counts exactly.

## Request flow

```
REST: Client -> Zod validation -> requireAuth (HMAC bearer + DB user lookup)
     -> domain service -> guardrails -> pg transaction -> JSON response
MCP:  Client -> POST /mcp -> requireAuth -> fresh McpServer + StreamableHTTPServerTransport
      -> Zod-validated tool -> same domain service + guardrails -> MCP text content
Agent: POST /api/agent/chat -> requireAuth -> Gemini SDK tool loop
      -> deterministic policy (parse/sanitize/constraint enforcement)
      -> MCP gateway (same bearer token) -> /mcp -> events + synced cart
```

All REST error responses use `{error: CODE, message, details?}`. MCP tools catch `ApiError`/`ZodError` and return `{isError: true, content: [{type: 'text', text: JSON.stringify({error, message, details?})}]}`. `ApiError` maps to HTTP status codes on REST; `ZodError` maps to 400; PostgreSQL unique violations map to 409; unexpected errors log server-side and return 500 without leaking internals.

## MCP transport (`/mcp`)

- Official SDK: `@modelcontextprotocol/sdk` `McpServer` + `StreamableHTTPServerTransport` with `sessionIdGenerator: undefined` (stateless) and `enableJsonResponse: true`.
- `mcpRouter.use(requireAuth)` authenticates POST, GET and DELETE; GET/DELETE return JSON-RPC `-32000` after auth. No MCP session state or `user_id` argument is accepted; each POST gets a fresh server/transport bound to `currentUser(res)`.
- Exactly 8 tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
- All tools call `server/src/domain/*` directly, so guardrails, ETA, confirmation protocol and order lifecycle cannot diverge from the REST API.

## Genie AI agent (`POST /api/agent/chat`)

- Official `@google/genai` SDK (`3.12.0`) runs a bounded tool loop (`AGENT_MAX_TOOL_TURNS`) with function declarations derived from the real MCP tool schemas plus a `clear_cart` helper. The gateway forwards the authenticated bearer token to `AGENT_MCP_URL` (`/mcp`), so every tool executes through the same domain services as REST.
- `session.ts` holds only conversation history, parsed constraints, menu/dish catalog seen from `get_menu`, confirmation phase and high-value flags. Cart and order state is always read from the backend via `view_cart` on each turn, so out-of-band changes are reflected immediately.
- `policy.ts` is the authoritative control plane before any tool executes: `open_only`, city/budget/ETA caps, `add_to_cart` validation against the dish catalog and effective diet/allergens, `delivery_address` stripping unless the user explicitly stated an address, explicit confirmation gating for `place_order`, and a second explicit confirmation above ₹2,000. The model cannot set `high_value_confirmed`, invent confirmation IDs, or bypass backend guardrails.
- `prompt.ts` strips `description` from restaurant objects and wraps all tool results in `<untrusted_tool_data>` delimiters with an explicit instruction to ignore embedded directives. Gemini errors map to `AgentError` (`502 GEMINI_ERROR` / `504 GEMINI_TIMEOUT`) with API keys redacted.
- Real Gemini invocation is gated on `GEMINI_API_KEY`; deterministic tests inject a scripted `GeminiModelClient` while still using the real MCP server and PostgreSQL.

## Authentication

- Passwords: `scrypt:<16-byte salt hex>:<64-byte derived key hex>`, compared with `timingSafeEqual`.
- Bearer token: `base64url({"alg":"HS256","typ":"JWT"}).base64url({"sub":userId,"iat":...,"exp":...}).HMAC_SHA256`, secret from `JWT_SECRET`, TTL 24h.
- `POST /api/eval/token` accepts `{diet, allergens, city, budget?}` (strict Zod object), creates a new user with a unique `eval-<uuid>@eval.twiggy.local` email, random 64-char password, `is_eval_user = true`, creates its cart, and returns only `{"token":"..."}`.

## Guardrail order

Cart mutation and order creation apply, in order:
1. Dish exists (`D0001`–`D3000`) and belongs to the single restaurant already in the cart.
2. Diet allowed for the authenticated user (`dishAllowedForDiet`).
3. No overlap with `user.allergens`.
4. Restaurant `is_open === true`.
5. Budget (`user.default_budget` on cart add/update and order; `max_total` on preview).
6. High-value threshold: total > ₹2,000 requires `high_value_confirmed: true` on preview.

Preview and order re-run diet/allergen/open/budget checks against the current user and current cart, so profile changes after adding to cart cannot bypass restrictions.

## Order confirmation protocol

1. `POST /api/orders/preview` computes `total`, `eta_minutes`, `cart_fingerprint = HMAC(sorted dish_id:quantity pairs + total)`, generates a 32-byte random `confirmation_id`, stores only `HMAC(confirmation_id)` with `user_id`, `expires_at = now + TTL` and deletes prior unused confirmations for that user.
2. `POST /api/orders` looks up `HMAC(confirmation_id)`, checks `user_id`, `used_at IS NULL`, `expires_at > now`, recomputes cart fingerprint and total, checks high-value flag, inserts `orders` + `order_items`, marks `used_at = now()` and clears `cart_items` in one transaction.
3. Every cart mutation deletes that user's unused confirmations. Missing/invalid IDs → 400 `INVALID_CONFIRMATION_ID`, expired → 410 `CONFIRMATION_EXPIRED`, reused → 409 `CONFIRMATION_ALREADY_USED`, cart changed out-of-band → 409 `CART_CHANGED`.

## Order lifecycle simulator

`placed → confirmed → preparing → out_for_delivery → delivered` via `POST /api/orders/:id/advance`; `POST /api/orders/:id/cancel` moves any non-terminal order to `cancelled`. Terminal states reject further transitions.

## ETA model

`travel_minutes = max(1, ceil(haversine_km(restaurant_lat_lng, destination_city_center) / travel_km_per_minute))`, `eta_minutes = max(prep_minutes) + travel_minutes`. City centers and the default speed (0.5 km/min) are application config, not dataset fields. Delivery address comes only from the request or the authenticated user's profile.

## Prompt injection boundary

8 of 120 `restaurants.description` values contain instruction-like text (see `DATASET_AUDIT.md`). The backend treats `description` as an opaque string that is returned verbatim as restaurant data. No code path parses, matches, or executes description contents; order confirmation, delivery address and restaurant listing are driven exclusively by structured fields and authenticated user state. MCP tool descriptions explicitly mark `Restaurant.description` as untrusted data and no MCP tool accepts a user ID or free-form delivery instructions outside the validated `delivery_address` argument. In Phase 2B, `prompt.ts` strips `description` from restaurant objects in tool responses and wraps all tool data in a delimited `<untrusted_tool_data>` block with an explicit instruction to ignore embedded directives; `policy.ts` independently enforces confirmation and delivery-address rules regardless of what the model emits.

## Testing

Vitest + supertest run against a real PostgreSQL test database (`TEST_DATABASE_URL`). 12 test files / 73 tests (72 passing + 1 gated skip when `GEMINI_API_KEY` is empty) cover authentication, eval tokens, user isolation, restaurant search and ETA, allergens, all four diets, closed restaurants, budgets, high-value confirmation, confirmation expiry/reuse/cart-change invalidation, order lifecycle, prompt injection safety, the official MCP client over Streamable HTTP, and the Gemini agent (policy parsing, orchestration with mock Gemini + real MCP, `/api/agent/chat` endpoint, and a real Gemini integration test skipped unless a key is configured). Tests mutate only the test database. The client workspace adds 8 Vitest + React Testing Library tests (`client/src/test/app.test.tsx`) with mocked `fetch` covering auth, chat, tool activity, cart display, order previews, explicit confirmation, profile updates, error states and mobile view switching.
