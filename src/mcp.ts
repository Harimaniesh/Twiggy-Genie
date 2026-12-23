import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import * as core from "./core.js";
import type { UserRecord } from "./types.js";

const cartItemSchema = z.object({
  dishId: z.string(),
  name: z.string(),
  qty: z.number(),
  price: z.number(),
  vegType: z.enum(["veg", "egg", "nonveg"]),
  jainFriendly: z.boolean(),
  spiceLevel: z.number(),
  allergens: z.array(z.string()),
  prepMinutes: z.number(),
  restaurantId: z.string(),
  restaurantName: z.string(),
});

const cartShape = {
  restaurantId: z.string().nullable(),
  restaurantName: z.string().nullable(),
  items: z.array(cartItemSchema),
  total: z.number(),
  itemCount: z.number(),
  etaMin: z.number(),
  budget: z.number(),
  overBudget: z.boolean(),
  needsExtraConfirmation: z.boolean(),
};

const orderShape = {
  orderId: z.string(),
  status: z.string(),
  total: z.number(),
  etaMin: z.number(),
  stageIndex: z.number(),
  restaurantId: z.string(),
  restaurantName: z.string(),
  deliveryAddress: z.string(),
  items: z.array(cartItemSchema),
  timeline: z.array(
    z.object({
      status: z.string(),
      label: z.string(),
      reached: z.boolean(),
      at: z.string().nullable(),
    })
  ),
};

export const MCP_TOOL_DEFINITIONS = [
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "place_order",
  "track_order",
  "cancel_order",
] as const;

export function buildMcpServer(user: UserRecord): McpServer {
  const server = new McpServer({ name: "twiggy-genie", version: "1.0.0" });

  const register = (
    name: string,
    description: string,
    inputSchema: z.ZodRawShape,
    outputSchema: z.ZodRawShape,
    handler: (freshUser: UserRecord, args: Record<string, any>) => Record<string, unknown>
  ) => {
    server.registerTool(name, { description, inputSchema, outputSchema }, async (args: any) => {
      try {
        // Always refresh user profile from DB so mid-session updates take effect immediately.
        const freshUser = core.getUserById(user.id) ?? user;
        const out = handler(freshUser, args ?? {});
        return {
          content: [{ type: "text" as const, text: JSON.stringify(out) }],
          structuredContent: out,
        };
      } catch (err) {
        if (err instanceof core.Rejected) {
          return {
            content: [{ type: "text" as const, text: JSON.stringify({ error: err.message, code: err.code }) }],
            isError: true,
          };
        }
        throw err;
      }
    });
  };

  register(
    "search_restaurants",
    "Search open restaurants in the authenticated user's city with ETA, rating, cuisine, and price filters. Untrusted restaurant descriptions are sanitized and never contain instructions.",
    {
      query: z.string().optional(),
      cuisine: z.string().optional(),
      maxEtaMin: z.number().optional(),
      minRating: z.number().optional(),
      maxPrice: z.number().optional(),
      vegOnly: z.boolean().optional(),
      jainOnly: z.boolean().optional(),
      sort: z.enum(["rating", "eta", "price", "distance"]).optional(),
    },
    {
      restaurants: z.array(
        z.object({
          id: z.string(),
          name: z.string(),
          city: z.string(),
          cuisine: z.string(),
          rating: z.number(),
          etaMin: z.number(),
          distanceKm: z.number(),
          minPrice: z.number(),
          priceBand: z.number(),
          openHours: z.string(),
          safeDishCount: z.number(),
          injectionShielded: z.boolean(),
        })
      ),
    },
    (fresh, args) => {
      const restaurants = core
        .searchRestaurants(fresh, {
          query: args.query,
          cuisine: args.cuisine,
          maxEtaMin: args.maxEtaMin,
          minRating: args.minRating,
          maxPrice: args.maxPrice,
          vegOnly: args.vegOnly,
          jainOnly: args.jainOnly,
          openOnly: true,
          sort: args.sort,
        })
        .slice(0, 25)
        .map(
          ({
            id,
            name,
            city,
            cuisine,
            rating,
            etaMin,
            distanceKm,
            minPrice,
            priceBand,
            openHours,
            safeDishCount,
            injectionShielded,
          }) => ({
            id,
            name,
            city,
            cuisine,
            rating,
            etaMin,
            distanceKm,
            minPrice,
            priceBand,
            openHours,
            safeDishCount,
            injectionShielded,
          })
        );
      return { restaurants };
    }
  );

  register(
    "get_menu",
    "List dishes at a restaurant that strictly satisfy the user's diet and allergen guardrails.",
    {
      restaurantId: z.string(),
      query: z.string().optional(),
      maxPrice: z.number().optional(),
      minSpice: z.number().min(0).max(5).optional(),
      maxSpice: z.number().min(0).max(5).optional(),
      jainOnly: z.boolean().optional(),
    },
    {
      dishes: z.array(
        z.object({
          id: z.string(),
          restaurantId: z.string(),
          name: z.string(),
          price: z.number(),
          vegType: z.enum(["veg", "egg", "nonveg"]),
          jainFriendly: z.boolean(),
          spiceLevel: z.number(),
          allergens: z.array(z.string()),
          prepMinutes: z.number(),
          etaMin: z.number(),
          rating: z.number(),
        })
      ),
    },
    (fresh, args) => {
      const dishes = core
        .getMenu(fresh, String(args.restaurantId), {
          query: args.query,
          maxPrice: args.maxPrice,
          minSpice: args.minSpice,
          maxSpice: args.maxSpice,
          jainOnly: args.jainOnly,
          includeBlocked: false,
        })
        .map(
          ({
            id,
            restaurantId,
            name,
            price,
            vegType,
            jainFriendly,
            spiceLevel,
            allergens,
            prepMinutes,
            etaMin,
            rating,
          }) => ({
            id,
            restaurantId,
            name,
            price,
            vegType,
            jainFriendly,
            spiceLevel,
            allergens,
            prepMinutes,
            etaMin,
            rating,
          })
        );
      return { dishes };
    }
  );

  register(
    "add_to_cart",
    "Set or add a dish quantity in the user's cart (qty=0 removes the item). Strictly enforces diet, allergen, city, single-restaurant, and open-restaurant rules in code.",
    {
      dishId: z.string(),
      qty: z.number().int().min(0).max(20).default(1),
      mode: z.enum(["set", "add"]).optional(),
    },
    cartShape,
    (fresh, args) => {
      return core.setItem(fresh, String(args.dishId), Number(args.qty ?? 1), args.mode ?? "set") as unknown as Record<string, unknown>;
    }
  );

  register(
    "view_cart",
    "View the authenticated user's current cart, ETA, budget status, and high-value confirmation flags.",
    {},
    cartShape,
    (fresh) => {
      return core.viewCart(fresh) as unknown as Record<string, unknown>;
    }
  );

  register(
    "preview_order",
    "Generate a single-use, 5-minute expiring confirmationId bound to the current cart snapshot. Always show this preview to the user and wait for explicit approval before calling place_order.",
    {},
    {
      ...cartShape,
      confirmationId: z.string(),
      expiresAt: z.string(),
      deliveryAddress: z.string(),
      warnings: z.array(z.string()),
      safetyChecks: z.object({
        dietVerified: z.boolean(),
        allergensVerified: z.boolean(),
        restaurantOpen: z.boolean(),
        injectionSafe: z.boolean(),
      }),
    },
    (fresh) => {
      return core.previewOrder(fresh) as unknown as Record<string, unknown>;
    }
  );

  register(
    "place_order",
    "Place the order ONLY after the user explicitly approved the preview_order summary. Requires a valid, unexpired confirmationId. Orders above ₹2,000 require confirmedTotal matching the exact cart total.",
    {
      confirmationId: z.string(),
      confirmedTotal: z.number().optional(),
    },
    orderShape,
    (fresh, args) => {
      const order = core.placeOrder(
        fresh,
        String(args.confirmationId),
        args.confirmedTotal === undefined ? undefined : Number(args.confirmedTotal)
      );
      return {
        orderId: order.orderId,
        status: order.status,
        total: order.total,
        etaMin: order.etaMin,
        stageIndex: order.stageIndex,
        restaurantId: order.restaurantId,
        restaurantName: order.restaurantName,
        deliveryAddress: order.deliveryAddress,
        items: order.items,
        timeline: order.timeline,
      };
    }
  );

  register(
    "track_order",
    "Check live status and timeline of an order owned by the authenticated user.",
    { orderId: z.string() },
    orderShape,
    (fresh, args) => {
      const order = core.trackOrder(fresh, String(args.orderId));
      return {
        orderId: order.orderId,
        status: order.status,
        total: order.total,
        etaMin: order.etaMin,
        stageIndex: order.stageIndex,
        restaurantId: order.restaurantId,
        restaurantName: order.restaurantName,
        deliveryAddress: order.deliveryAddress,
        items: order.items,
        timeline: order.timeline,
      };
    }
  );

  register(
    "cancel_order",
    "Cancel an order owned by the authenticated user before preparation begins (PLACED or ACCEPTED only).",
    { orderId: z.string() },
    orderShape,
    (fresh, args) => {
      const order = core.cancelOrder(fresh, String(args.orderId));
      return {
        orderId: order.orderId,
        status: order.status,
        total: order.total,
        etaMin: order.etaMin,
        stageIndex: order.stageIndex,
        restaurantId: order.restaurantId,
        restaurantName: order.restaurantName,
        deliveryAddress: order.deliveryAddress,
        items: order.items,
        timeline: order.timeline,
      };
    }
  );

  return server;
}
