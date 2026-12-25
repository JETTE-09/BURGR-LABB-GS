import React from "react";
import RecipesCostingCommandCenter from "./RecipesCostingCommandCenter";
import ProductsMenuCommandCenter from "./ProductsMenuCommandCenter";
import InventoryStocktakesCommandCenter from "./InventoryStocktakesCommandCenter";
import Purchasing from "./Purchasing";
import WasteLog from "./WasteLog";
import Suppliers from "./Suppliers";

export default function InventoryHub({ initialTab = "catalog" }) {
  switch (initialTab) {
    case "recipes": return <RecipesCostingCommandCenter />;
    case "stock": return <InventoryStocktakesCommandCenter />;
    case "waste": return <WasteLog />;
    case "suppliers": return <Suppliers />;
    case "purchasing": return <Purchasing />;
    default: return <ProductsMenuCommandCenter />;
  }
}
