import { AdminAccessPage } from "./pages/AdminAccessPage";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { ScrollToTop } from "./components/ScrollToTop";
import { AuthProvider } from "./context/AuthContext";
import { SavedListProvider } from "./context/SavedListContext";
import { CartProvider } from "./context/CartContext";
import { CurrencyProvider } from "./context/CurrencyContext";
import { ProductsProvider } from "./context/ProductsContext";
import { ProtectedRoute } from "./components/ProtectedRoute";
import { Layout } from "./components/Layout";
import { HomePage } from "./pages/HomePage";
import { ProductPage } from "./pages/ProductPage";
import { CartPage } from "./pages/CartPage";
import { CategoryPage } from "./pages/CategoryPage";
import { CategoriesPage } from "./pages/CategoriesPage";
import { SearchPage } from "./pages/SearchPage";
import { ProductsPage } from "./pages/ProductsPage";
import { LoginPage } from "./pages/LoginPage";
import { SignupPage } from "./pages/SignupPage";
import { ForgotPasswordPage } from "./pages/ForgotPasswordPage";
import { ResetPasswordPage } from "./pages/ResetPasswordPage";
import { AccountPage } from "./pages/AccountPage";
import { OrdersPage } from "./pages/OrdersPage";
import { OrderDetailPage } from "./pages/OrderDetailPage";
import { ListsPage } from "./pages/ListsPage";
import { SharedWishlistPage } from "./pages/SharedWishlistPage";
import { SellerPage } from "./pages/SellerPage";
import { HistoryPage } from "./pages/HistoryPage";
import { CheckoutPage } from "./pages/CheckoutPage";
import { PesapalReturnPage } from "./pages/PesapalReturnPage";
import { CheckoutConfirmationPage } from "./pages/CheckoutConfirmationPage";
import { ExportsPage } from "./pages/ExportsPage";
import { ExportOrderConfirmationPage } from "./pages/ExportOrderConfirmationPage";
import { KitchenShopPage } from "./pages/KitchenShopPage";
import { KitchenAislePage } from "./pages/KitchenAislePage";
import { KitchenCategoriesPage } from "./pages/KitchenCategoriesPage";
import { KitchenProductsPage } from "./pages/KitchenProductsPage";
import { KitchenSearchPage } from "./pages/KitchenSearchPage";
import { CosmeticsShopPage } from "./pages/CosmeticsShopPage";
import { CosmeticsCategoriesPage } from "./pages/CosmeticsCategoriesPage";
import { CosmeticsAislePage } from "./pages/CosmeticsAislePage";
import { CosmeticsProductsPage } from "./pages/CosmeticsProductsPage";
import { CosmeticsSearchPage } from "./pages/CosmeticsSearchPage";
import { PharmacyShopPage } from "./pages/PharmacyShopPage";
import { PharmacyCategoriesPage } from "./pages/PharmacyCategoriesPage";
import { PharmacyAislePage } from "./pages/PharmacyAislePage";
import { PharmacyProductsPage } from "./pages/PharmacyProductsPage";
import { PharmacySearchPage } from "./pages/PharmacySearchPage";
import { MedConnectPage } from "./pages/MedConnectPage";
import { PrivacyPolicyPage } from "./pages/PrivacyPolicyPage";
import { NotFoundPage } from "./pages/NotFoundPage";


export default function App() {
  return (
    <BrowserRouter>
      <ScrollToTop />
      <AuthProvider>
        <SavedListProvider>
          <CurrencyProvider>
            <ProductsProvider>
              <CartProvider>
                <Routes>
                <Route element={<Layout />}>
                  <Route index element={<HomePage />} />
                  <Route path="product/:id" element={<ProductPage />} />
                  <Route path="cart" element={<CartPage />} />
                  <Route path="checkout" element={<CheckoutPage />} />
                  <Route path="checkout/pesapal/return" element={<PesapalReturnPage />} />
                  <Route
                    path="checkout/confirmation/:id"
                    element={<CheckoutConfirmationPage />}
                  />
                  <Route path="categories" element={<CategoriesPage />} />
                  <Route path="exports" element={<ExportsPage />} />
                  <Route
                    path="exports/confirmation"
                    element={<ExportOrderConfirmationPage />}
                  />
                  <Route path="kitchen" element={<KitchenShopPage />} />
                  <Route
                    path="kitchen/categories"
                    element={<KitchenCategoriesPage />}
                  />
                  <Route
                    path="kitchen/aisle/:aisleId"
                    element={<KitchenAislePage />}
                  />
                  <Route
                    path="kitchen/products"
                    element={<KitchenProductsPage />}
                  />
                  <Route path="kitchen/search" element={<KitchenSearchPage />} />
                  <Route path="cosmetics" element={<CosmeticsShopPage />} />
                  <Route
                    path="cosmetics/categories"
                    element={<CosmeticsCategoriesPage />}
                  />
                  <Route
                    path="cosmetics/aisle/:aisleId"
                    element={<CosmeticsAislePage />}
                  />
                  <Route
                    path="cosmetics/products"
                    element={<CosmeticsProductsPage />}
                  />
                  <Route path="cosmetics/search" element={<CosmeticsSearchPage />} />
                  <Route path="pharmacy" element={<PharmacyShopPage />} />
                  <Route path="pharmacy/medconnect" element={<MedConnectPage />} />
                  <Route path="pharmacy/categories" element={<PharmacyCategoriesPage />} />
                  <Route path="pharmacy/aisle/:aisleId" element={<PharmacyAislePage />} />
                  <Route path="pharmacy/products" element={<PharmacyProductsPage />} />
                  <Route path="pharmacy/search" element={<PharmacySearchPage />} />
                  <Route path="products" element={<ProductsPage />} />
                  <Route path="category/:categoryId" element={<CategoryPage />} />
                  <Route path="search" element={<SearchPage />} />
                  <Route path="admin-access" element={<ProtectedRoute><AdminAccessPage /></ProtectedRoute>} />
                  <Route path="login" element={<LoginPage />} />
                  <Route path="signup" element={<SignupPage />} />
                  <Route path="forgot-password" element={<ForgotPasswordPage />} />
                  <Route path="reset-password" element={<ResetPasswordPage />} />
                  <Route
                    path="account"
                    element={
                      <ProtectedRoute>
                        <AccountPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="orders"
                    element={
                      <ProtectedRoute>
                        <OrdersPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route
                    path="orders/:id"
                    element={
                      <ProtectedRoute>
                        <OrderDetailPage />
                      </ProtectedRoute>
                    }
                  />
                  <Route path="lists" element={<ListsPage />} />
                  <Route path="lists/shared/:token" element={<SharedWishlistPage />} />
                  <Route path="seller/:slug" element={<SellerPage />} />
                  <Route path="history" element={<HistoryPage />} />
                  <Route path="privacy" element={<PrivacyPolicyPage />} />
                  <Route path="*" element={<NotFoundPage />} />
                </Route>
              </Routes>
            </CartProvider>
          </ProductsProvider>
        </CurrencyProvider>
        </SavedListProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
