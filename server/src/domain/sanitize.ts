export interface SafeRestaurant {
  restaurant_id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  price_band: number;
  is_open: boolean;
}

export function toSafeRestaurant(row: {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rating: number;
  priceBand: number;
  isOpen: boolean;
}): SafeRestaurant {
  return {
    restaurant_id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    rating: row.rating,
    price_band: row.priceBand,
    is_open: row.isOpen,
  };
}
