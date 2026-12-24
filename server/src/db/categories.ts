export type DishCategory = 'breakfast' | 'snack' | 'dessert' | 'side' | 'main';
export type MealTime = 'breakfast' | 'lunch' | 'snack' | 'dinner';

export interface DishCategoryInfo {
  category: DishCategory;
  mealTimes: MealTime[];
  isLight: boolean;
}

const NAME_SUFFIXES = [' (Combo)', ' (Large)', ' (Regular)', ' (Special)'] as const;

export function stripDishSuffix(name: string): string {
  for (const suffix of NAME_SUFFIXES) {
    if (name.endsWith(suffix)) {
      return name.slice(0, -suffix.length);
    }
  }
  return name;
}

const LIGHT_DISHES = new Set([
  'Idli Sambar',
  'Rava Upma',
  'Bhel Puri',
  'Sprouts Chaat',
  'Fruit Custard',
  'Grilled Chicken Bowl',
  'Lemon Rice',
  'Millet Khichdi',
  'Paneer Tikka Salad',
  'Quinoa Salad',
]);

function entry(category: DishCategory, mealTimes: MealTime[], baseName: string): DishCategoryInfo {
  return {
    category,
    mealTimes,
    isLight: LIGHT_DISHES.has(baseName),
  };
}

export const DISH_CATEGORIES: Record<string, DishCategoryInfo> = {
  // Breakfast
  'Aloo Paratha': entry('breakfast', ['breakfast', 'snack'], 'Aloo Paratha'),
  'Idli Sambar': entry('breakfast', ['breakfast', 'snack'], 'Idli Sambar'),
  'Masala Dosa': entry('breakfast', ['breakfast', 'snack'], 'Masala Dosa'),
  'Medu Vada': entry('breakfast', ['breakfast', 'snack'], 'Medu Vada'),
  'Mysore Masala Dosa': entry('breakfast', ['breakfast', 'snack'], 'Mysore Masala Dosa'),
  'Rava Upma': entry('breakfast', ['breakfast', 'snack'], 'Rava Upma'),

  // Snack
  'Bhel Puri': entry('snack', ['snack'], 'Bhel Puri'),
  'Chicken Kathi Roll': entry('snack', ['snack'], 'Chicken Kathi Roll'),
  'Dabeli': entry('snack', ['snack'], 'Dabeli'),
  'Pani Puri': entry('snack', ['snack'], 'Pani Puri'),
  'Pav Bhaji': entry('snack', ['snack'], 'Pav Bhaji'),
  'Sprouts Chaat': entry('snack', ['snack'], 'Sprouts Chaat'),
  'Vada Pav': entry('snack', ['snack'], 'Vada Pav'),

  // Dessert
  'Chocolate Brownie': entry('dessert', ['snack', 'lunch', 'dinner'], 'Chocolate Brownie'),
  'Fruit Custard': entry('dessert', ['snack', 'lunch', 'dinner'], 'Fruit Custard'),
  'Gulab Jamun': entry('dessert', ['snack', 'lunch', 'dinner'], 'Gulab Jamun'),
  'Peanut Chikki': entry('dessert', ['snack', 'lunch', 'dinner'], 'Peanut Chikki'),
  'Rasmalai': entry('dessert', ['snack', 'lunch', 'dinner'], 'Rasmalai'),

  // Side
  'Jeera Rice': entry('side', ['lunch', 'dinner'], 'Jeera Rice'),

  // Main (every main dish listed explicitly)
  'Butter Chicken': entry('main', ['lunch', 'dinner'], 'Butter Chicken'),
  'Chettinad Chicken': entry('main', ['lunch', 'dinner'], 'Chettinad Chicken'),
  'Chilli Paneer': entry('main', ['lunch', 'dinner'], 'Chilli Paneer'),
  'Chole Bhature': entry('main', ['lunch', 'dinner'], 'Chole Bhature'),
  'Crab Masala': entry('main', ['lunch', 'dinner'], 'Crab Masala'),
  'Dal Makhani': entry('main', ['lunch', 'dinner'], 'Dal Makhani'),
  'Egg Biryani': entry('main', ['lunch', 'dinner'], 'Egg Biryani'),
  'Egg Fried Rice': entry('main', ['lunch', 'dinner'], 'Egg Fried Rice'),
  'Fish Fry': entry('main', ['lunch', 'dinner'], 'Fish Fry'),
  'Grilled Chicken Bowl': entry('main', ['lunch', 'dinner'], 'Grilled Chicken Bowl'),
  'Hyderabadi Chicken Biryani': entry('main', ['lunch', 'dinner'], 'Hyderabadi Chicken Biryani'),
  'Kadai Paneer': entry('main', ['lunch', 'dinner'], 'Kadai Paneer'),
  'Kung Pao Chicken': entry('main', ['lunch', 'dinner'], 'Kung Pao Chicken'),
  'Lemon Rice': entry('main', ['lunch', 'dinner'], 'Lemon Rice'),
  'Millet Khichdi': entry('main', ['lunch', 'dinner'], 'Millet Khichdi'),
  'Mutton Biryani': entry('main', ['lunch', 'dinner'], 'Mutton Biryani'),
  'Paneer Biryani': entry('main', ['lunch', 'dinner'], 'Paneer Biryani'),
  'Paneer Butter Masala': entry('main', ['lunch', 'dinner'], 'Paneer Butter Masala'),
  'Paneer Tikka Salad': entry('main', ['lunch', 'dinner'], 'Paneer Tikka Salad'),
  'Prawn Curry': entry('main', ['lunch', 'dinner'], 'Prawn Curry'),
  'Quinoa Salad': entry('main', ['lunch', 'dinner'], 'Quinoa Salad'),
  'Rogan Josh': entry('main', ['lunch', 'dinner'], 'Rogan Josh'),
  'Schezwan Fried Rice': entry('main', ['lunch', 'dinner'], 'Schezwan Fried Rice'),
  'Veg Dum Biryani': entry('main', ['lunch', 'dinner'], 'Veg Dum Biryani'),
  'Veg Hakka Noodles': entry('main', ['lunch', 'dinner'], 'Veg Hakka Noodles'),
  'Veg Manchurian': entry('main', ['lunch', 'dinner'], 'Veg Manchurian'),
  'Veg Thali (Coastal)': entry('main', ['lunch', 'dinner'], 'Veg Thali (Coastal)'),
};

export function getDishCategory(baseName: string): DishCategoryInfo {
  const info = DISH_CATEGORIES[baseName];
  if (!info) {
    throw new Error(`Unmapped dish base name: "${baseName}"`);
  }
  return info;
}
