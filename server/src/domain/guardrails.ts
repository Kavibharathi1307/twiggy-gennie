import { config } from '../config.js';
import type { PublicUser } from '../auth/service.js';
import type { DishRow, RestaurantRow } from '../db/types.js';
import type { Diet } from '../schemas.js';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function dishAllowedForDiet(dish: DishRow, diet: Diet): boolean {
  switch (diet) {
    case 'jain':
      return dish.jain_friendly === true && dish.veg_type === 'veg';
    case 'veg':
      return dish.veg_type === 'veg';
    case 'eggetarian':
      return dish.veg_type === 'veg' || dish.veg_type === 'egg';
    case 'nonveg':
      return true;
  }
}

export function dishBlockedReasons(dish: DishRow, user: PublicUser): string[] {
  const reasons: string[] = [];
  if (!dishAllowedForDiet(dish, user.diet)) {
    reasons.push(`diet:${user.diet}`);
  }
  const allergens = dish.allergens.filter((a) => user.allergens.includes(a));
  if (allergens.length > 0) {
    reasons.push(`allergens:${allergens.join(',')}`);
  }
  return reasons;
}

export function assertDishAllowed(dish: DishRow, user: PublicUser): void {
  if (!dishAllowedForDiet(dish, user.diet)) {
    throw new ApiError(
      400,
      'DIET_RESTRICTION',
      `Dish ${dish.id} (${dish.name}) is not allowed for diet '${user.diet}'`,
    );
  }
  const conflicting = dish.allergens.filter((a) => user.allergens.includes(a));
  if (conflicting.length > 0) {
    throw new ApiError(
      400,
      'ALLERGEN_RESTRICTION',
      `Dish ${dish.id} (${dish.name}) contains allergen(s): ${conflicting.join(', ')}`,
      { allergens: conflicting },
    );
  }
}

export function assertRestaurantOpen(restaurant: RestaurantRow): void {
  if (!restaurant.is_open) {
    throw new ApiError(409, 'RESTAURANT_CLOSED', `Restaurant ${restaurant.id} is closed`);
  }
}

export function assertBudget(total: number, user: PublicUser, maxTotal?: number): void {
  if (user.default_budget !== null && total > user.default_budget) {
    throw new ApiError(
      400,
      'BUDGET_EXCEEDED',
      `Order total ${total} exceeds your default budget of ${user.default_budget}`,
      { total, budget: user.default_budget },
    );
  }
  if (maxTotal !== undefined && total > maxTotal) {
    throw new ApiError(
      400,
      'BUDGET_EXCEEDED',
      `Order total ${total} exceeds maximum total ${maxTotal}`,
      { total, max_total: maxTotal },
    );
  }
}

export function requiresHighValueConfirmation(total: number): boolean {
  return total > config.highValueThreshold;
}

export function assertHighValueConfirmed(total: number, confirmed?: boolean): boolean {
  const required = requiresHighValueConfirmation(total);
  if (required && confirmed !== true) {
    throw new ApiError(
      409,
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      `Orders above ₹${config.highValueThreshold} require explicit high_value_confirmed: true`,
      { total, threshold: config.highValueThreshold },
    );
  }
  return required;
}
