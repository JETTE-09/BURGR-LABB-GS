import React from "react";
import RecipesCostingCommandCenter from "./RecipesCostingCommandCenter";
import ProductsMenuCommandCenter from "./ProductsMenuCommandCenter";
import InventoryStocktakesCommandCenter from "./InventoryStocktakesCommandCenter";
import PurchasingCommandCenter from "./PurchasingCommandCenter";
import WasteSpoilageCommandCenter from "./WasteSpoilageCommandCenter";
import SuppliersCommandCenter from "./SuppliersCommandCenter";

export default function InventoryHub({ initialTab = "catalog" }) {
  switch (initialTab) {
    case "recipes": return <RecipesCostingCommandCenter />;
    case "stock": return <InventoryStocktakesCommandCenter />;
    case "waste": return <WasteSpoilageCommandCenter />;
    case "suppliers": return <SuppliersCommandCenter />;
    case "purchasing": return <PurchasingCommandCenter />;
    default: return <ProductsMenuCommandCenter />;
  }
}
