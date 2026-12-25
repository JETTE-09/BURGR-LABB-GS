import React from "react";
import RawMaterialsRecipes from "./RawMaterialsRecipes";
import ProductsMenuCommandCenter from "./ProductsMenuCommandCenter";
import StockControl from "./StockControl";
import Purchasing from "./Purchasing";
import WasteLog from "./WasteLog";
import Suppliers from "./Suppliers";

export default function InventoryHub({ initialTab = "catalog" }) {
  switch (initialTab) {
    case "recipes": return <RawMaterialsRecipes />;
    case "stock": return <StockControl />;
    case "waste": return <WasteLog />;
    case "suppliers": return <Suppliers />;
    case "purchasing": return <Purchasing />;
    default: return <ProductsMenuCommandCenter />;
  }
}
