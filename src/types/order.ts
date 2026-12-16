export type OrderItem = {
  id: string;
  product_id: string;
  product_title: string;
  product_image: string | null;
  unit_price: number;
  quantity: number;
  line_total: number;
};

export type Order = {
  id: string;
  order_type?: "retail" | "export";
  status: string;
  email: string;
  full_name: string;
  phone?: string | null;
  address_line1?: string;
  address_line2?: string | null;
  city: string;
  district?: string | null;
  notes?: string | null;
  subtotal: number;
  delivery_fee: number;
  total: number;
  currency: string;
  created_at: string;
  order_items?: OrderItem[];
};

export type CreateOrderPayload = {
  orderType?: "retail" | "export";
  userId?: string;
  email: string;
  fullName: string;
  phone?: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  district?: string;
  notes?: string;
  /** Optional checkout stock hold from POST /orders/reserve. */
  reservationId?: string;
  /** Client retry key; also sent as Idempotency-Key header. */
  idempotencyKey?: string;
  subtotal: number;
  deliveryFee: number;
  total: number;
  items: {
    productId: string;
    title: string;
    image?: string;
    unitPrice: number;
    quantity: number;
  }[];
  paymentMethod?: "cod" | "pesapal";
};

export type PesapalCheckout = {
  provider: "pesapal";
  redirectUrl: string;
  trackingId: string;
  merchantReference: string;
};

export type CreatedOrder = {
  order: Order;
  payment?: PesapalCheckout;
};
