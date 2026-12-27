import { z } from 'zod';

export const dietSchema = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);
export const allergenSchema = z.enum([
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
]);
export const citySchema = z.enum([
  'Bengaluru',
  'Chennai',
  'Delhi',
  'Hyderabad',
  'Mumbai',
  'Pune',
]);
export const vegTypeSchema = z.enum(['veg', 'egg', 'nonveg']);

export type Diet = z.infer<typeof dietSchema>;
export type Allergen = z.infer<typeof allergenSchema>;
export type City = z.infer<typeof citySchema>;

export const profileSchema = z.strictObject({
  diet: dietSchema,
  allergens: z.array(allergenSchema),
  city: citySchema,
  budget: z.number().int().positive().optional(),
});

export const signupSchema = z.strictObject({
  email: z.email().max(254),
  password: z.string().min(8).max(128),
  name: z.string().trim().max(120).optional(),
  address: z.string().trim().max(300).optional(),
  city: citySchema.optional(),
  diet: dietSchema.optional(),
  allergens: z.array(allergenSchema).optional(),
  default_budget: z.number().int().positive().optional(),
});

export const loginSchema = z.strictObject({
  email: z.email().max(254),
  password: z.string().min(1).max(128),
});

export const updateProfileSchema = z.strictObject({
  name: z.string().trim().max(120).optional(),
  address: z.string().trim().max(300).optional(),
  city: citySchema.optional(),
  diet: dietSchema.optional(),
  allergens: z.array(allergenSchema).optional(),
  default_budget: z.number().int().positive().nullable().optional(),
});

export const restaurantSearchSchema = z.strictObject({
  city: citySchema.optional(),
  cuisine: z.string().trim().min(1).max(80).optional(),
  veg: z.enum(['true', 'false']).optional(),
  price_band: z.coerce.number().int().min(1).max(4).optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  max_eta_minutes: z.coerce.number().int().positive().optional(),
  open_only: z.enum(['true', 'false']).optional(),
  q: z.string().trim().min(1).max(120).optional(),
  limit: z.coerce.number().int().min(1).max(120).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export const addCartItemSchema = z.strictObject({
  dish_id: z.string().regex(/^D\d{4}$/),
  quantity: z.number().int().min(1).max(50),
});

export const updateCartItemSchema = z.strictObject({
  quantity: z.number().int().min(1).max(50),
});

export const previewSchema = z.strictObject({
  max_total: z.number().int().positive().optional(),
  high_value_confirmed: z.boolean().optional(),
});

export const createOrderSchema = z.strictObject({
  confirmation_id: z.string().min(16).max(256),
  delivery_address: z.string().trim().min(1).max(300).optional(),
});

export const agentChatSchema = z.strictObject({
  message: z.string().trim().min(1).max(2000),
  session_id: z.string().uuid().optional(),
});
