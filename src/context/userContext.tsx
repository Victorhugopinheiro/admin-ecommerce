import React, { createContext, useEffect, useState } from "react";
import api from "../service/api";
import { toast } from "react-toastify";
import type { Product } from "../types/productType";

export type { Product };

interface UserContextType {
  authenticated?: boolean;
  setAuthenticated: (authenticated: boolean) => void;
  logout: () => void;
  defininProducts: ({ products }: { products: Product[] }) => void;
  products?: Product[];
}

export const UserContext = createContext({} as UserContextType);

export const UserProvider = ({ children }: { children: React.ReactNode }) => {
  const [products, setProducts] = useState<Product[] | []>([]);
  const [authenticated, setAuthenticated] = useState(false);

  const logout = async () => {
    try {
      const response = await api.post("/api/users/logoutAdmin");

      if (response.data.success) {
        setAuthenticated(false);
        toast.success("Logout realizado com sucesso.");
        window.location.href = "/admin/login";
      } else {
        toast.error("Erro ao fazer logout.");
        setAuthenticated(false);
      }
    } catch (err) {
      toast.error("Erro ao fazer logout.");
    }
  };

  const defininProducts = ({ products }: { products: Product[] }) => {
    setProducts(products);
  };

  const verifyAuth = async () => {
    try {
      const response = await api.get("/api/users/adminDetails");

      if (response.data?.success) {
        setAuthenticated(true);
      } else {
        setAuthenticated(false);
        alert("Não autenticado. Verifique se o token é válido.");
      }
    } catch (err) {
      setAuthenticated(false);
    }
  };

  useEffect(() => {
    verifyAuth();

    return () => {};
  }, []);

  return (
    <UserContext.Provider
      value={{
        setAuthenticated,
        authenticated,
        logout,
        defininProducts,
        products,
      }}
    >
      {children}
    </UserContext.Provider>
  );
};
