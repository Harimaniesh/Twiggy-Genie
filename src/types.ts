export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export type VegType = "veg" | "egg" | "nonveg";
export type UserRole = "customer" | "delivery_agent" | "admin";
export type AppLanguage = "en" | "ta" | "hi";
export type LocationSelectionMethod = "GPS" | "Manual" | "Search";
export type AddressLabel = "Home" | "Office" | "Other";

export interface OrderDeliveryLocation {
  orderId?: string;
  customerId?: string;
  fullAddress: string;
  houseNo: string;
  street: string;
  area: string;
  city: string;
  state: string;
  postalCode: string;
  landmark: string;
  lat: number;
  lng: number;
  accuracyM?: number | null;
  selectionMethod: LocationSelectionMethod;
  confirmed: boolean;
  createdAt?: number;
}
export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export interface Profile {
  diet: Diet;
  allergens: string[];
  city: string;
  budget: number;
  address: string;
  lat: number;
  lng: number;
  phone?: string;
  notifyChannels?: Array<"sms" | "email" | "whatsapp">;
  language?: AppLanguage;
}

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  passwordHash: string;
  passwordSalt: string;
  isEval: boolean;
  profile: Profile;
  createdAt: number;
}

export interface SavedAddress {
  id: string;
  userId: string;
  label: AddressLabel;
  recipientName: string;
  phone: string;
  houseNo: string;
  street: string;
  landmark: string;
  city: string;
  state: string;
  postalCode: string;
  lat: number;
  lng: number;
  isDefault: boolean;
  formatted: string;
  createdAt: number;
  updatedAt: number;
}

export interface DeliveryAgent {
  id: string;
  userId: string | null;
  name: string;
  phone: string;
  maskedPhone: string;
  vehicleNo: string;
  city: string;
  rating: number;
  active: boolean;
  currentLat: number;
  currentLng: number;
}

export interface LocationPoint {
  id: string;
  orderId: string;
  agentId: string | null;
  lat: number;
  lng: number;
  etaMin: number;
  recordedAt: number;
}

export interface OrderMessage {
  id: string;
  orderId: string;
  senderId: string;
  senderRole: UserRole;
  senderName: string;
  body: string;
  status: "SENT" | "DELIVERED" | "READ";
  createdAt: number;
}

export interface AuditLogEntry {
  id: string;
  actorId: string | null;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  createdAt: number;
}

export interface RestaurantRecord {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  rawDescription: string;
  safeDescription: string;
  injectionFlagged: boolean;
  injectionPatterns: string[];
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
}

export interface DishRecord {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  price: number;
  prepMinutes: number;
  rating: number;
}

export interface CartItem {
  dishId: string;
  name: string;
  qty: number;
  price: number;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  prepMinutes: number;
  restaurantId: string;
  restaurantName: string;
}

export interface CartView {
  restaurantId: string | null;
  restaurantName: string | null;
  items: CartItem[];
  total: number;
  subtotal?: number;
  deliveryFee?: number;
  platformFee?: number;
  taxes?: number;
  payableTotal?: number;
  itemCount: number;
  etaMin: number;
  budget: number;
  overBudget: boolean;
  needsExtraConfirmation: boolean;
}

export interface OrderPreview extends CartView {
  confirmationId: string;
  expiresAt: string;
  deliveryAddress: string;
  warnings: string[];
  safetyChecks: {
    dietVerified: boolean;
    allergensVerified: boolean;
    restaurantOpen: boolean;
    injectionSafe: boolean;
  };
}

export interface OrderRecord {
  orderId: string;
  userId: string;
  restaurantId: string;
  restaurantName: string;
  items: CartItem[];
  total: number;
  status: OrderStatus;
  etaMin: number;
  stageIndex: number;
  deliveryAddress: string;
  placedAt: number;
  cancelled: boolean;
  stageOffset: number;
  paymentMethod?: string;
  paymentRef?: string;
  deliveryOtpVerified?: boolean;
  deliveryOtpRequired?: boolean;
  deliveryOtpPreviewHint?: string;
  agentId?: string | null;
  agent?: {
    id: string;
    name: string;
    phone: string;
    maskedPhone: string;
    vehicleNo: string;
    rating: number;
    currentLat: number;
    currentLng: number;
  } | null;
  restLat?: number;
  restLng?: number;
  destLat?: number;
  destLng?: number;
  agentLat?: number | null;
  agentLng?: number | null;
  hasLiveAgentGps?: boolean;
  trackingActive?: boolean;
  deliveryLocation?: OrderDeliveryLocation | null;
  detailedStatus?: string;
  detailedStageIndex?: number;
  detailedTimeline?: Array<{ code: string; label: string; reached: boolean }>;
  lastAgentAccuracyM?: number | null;
  lastAgentUpdatedAt?: number | null;
  refundStatus?: string;
  timeline: Array<{ status: OrderStatus; label: string; reached: boolean; at: string | null }>;
}

export const DELIVERY_STAGES_9: Array<{ code: string; label: string }> = [
  { code: "ORDER_PLACED", label: "Order Placed" },
  { code: "ORDER_CONFIRMED", label: "Order Confirmed" },
  { code: "PREPARING_ORDER", label: "Preparing Order" },
  { code: "READY_FOR_PICKUP", label: "Ready for Pickup" },
  { code: "AGENT_ASSIGNED", label: "Delivery Agent Assigned" },
  { code: "PICKED_UP", label: "Picked Up" },
  { code: "ON_THE_WAY", label: "On the Way" },
  { code: "NEAR_YOUR_LOCATION", label: "Near Your Location" },
  { code: "DELIVERED", label: "Delivered" },
];

export interface SecurityEvent {
  id: string;
  userId: string | null;
  kind:
    | "INJECTION_BLOCKED"
    | "ALLERGEN_BLOCKED"
    | "DIET_BLOCKED"
    | "CLOSED_RESTAURANT_BLOCKED"
    | "CITY_BLOCKED"
    | "CONFIRMATION_REJECTED"
    | "BUDGET_ESCALATION_BLOCKED"
    | "GROUP_ALLERGEN_BLOCKED";
  targetId: string;
  message: string;
  createdAt: number;
}

export interface GroupMember {
  id: string;
  name: string;
  diet: Diet;
  allergens: string[];
}

export interface GroupOrderView {
  code: string;
  hostUserId: string;
  restaurantId: string | null;
  restaurantName: string | null;
  combinedDiet: Diet;
  combinedAllergens: string[];
  members: GroupMember[];
  items: Array<{
    memberName: string;
    dishId: string;
    name: string;
    qty: number;
    price: number;
  }>;
  total: number;
  createdAt: number;
}

export interface RestaurantSearchFilters {
  query?: string;
  cuisine?: string;
  maxEtaMin?: number;
  minRating?: number;
  maxPrice?: number;
  vegOnly?: boolean;
  jainOnly?: boolean;
  openOnly?: boolean;
  sort?: "rating" | "eta" | "price" | "distance";
}

export interface MenuFilters {
  query?: string;
  maxPrice?: number;
  minSpice?: number;
  maxSpice?: number;
  jainOnly?: boolean;
  vegOnly?: boolean;
  includeBlocked?: boolean;
}

export interface PreferenceMemory {
  topRestaurants: Array<{ restaurantId: string; name: string; count: number }>;
  topDishes: Array<{ dishId: string; name: string; restaurantId: string; restaurantName: string; count: number }>;
  favoriteCuisines: string[];
  avgOrderValue: number;
  totalOrders: number;
  usualSuggestion: {
    dishId: string;
    name: string;
    restaurantId: string;
    restaurantName: string;
    price: number;
    reason: string;
  } | null;
}

export const CITY_CENTERS: Record<string, { lat: number; lng: number; defaultAddress: string }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, defaultAddress: "Indiranagar 100ft Rd, Bengaluru" },
  Mumbai: { lat: 19.076, lng: 72.8777, defaultAddress: "Bandra West, Mumbai" },
  Delhi: { lat: 28.6139, lng: 77.209, defaultAddress: "Connaught Place, New Delhi" },
  Hyderabad: { lat: 17.385, lng: 78.4867, defaultAddress: "Jubilee Hills, Hyderabad" },
  Chennai: { lat: 13.0827, lng: 80.2707, defaultAddress: "Adyar, Chennai" },
  Pune: { lat: 18.5204, lng: 73.8567, defaultAddress: "Koregaon Park, Pune" },
};

export const ORDER_STAGES: OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];

export const ORDER_STAGE_LABELS: Record<OrderStatus, string> = {
  PLACED: "Order Placed",
  ACCEPTED: "Accepted by Kitchen",
  PREPARING: "Being Prepared",
  OUT_FOR_DELIVERY: "Out for Delivery",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

export const HIGH_VALUE_THRESHOLD = 2000;
