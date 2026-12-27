import type { Allergen, City, Diet } from '../schemas.js';

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  address: string;
  city: string;
  diet: Diet;
  allergens: Allergen[];
  default_budget: number | null;
  is_eval_user: boolean;
  created_at: Date;
}

export interface RestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: Allergen[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface CartItemRow {
  dish_id: string;
  quantity: number;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  allergens: Allergen[];
  price: number;
  prep_minutes: number;
  restaurant_id: string;
}
