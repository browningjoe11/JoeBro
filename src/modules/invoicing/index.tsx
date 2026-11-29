import { Route, Routes } from "react-router-dom";
import type { ModuleDefinition } from "../../core/modules";
import { InvoiceList } from "./InvoiceList";
import { InvoicePage } from "./InvoicePage";
import "../sales/estimates.css";
import "./invoicing.css";

function InvoicingPage() {
  return (
    <Routes>
      <Route index element={<InvoiceList />} />
      <Route path=":number" element={<InvoicePage />} />
    </Routes>
  );
}

export const invoicingModule: ModuleDefinition = {
  id: "invoicing",
  label: "Invoicing",
  description: "Invoices for approved jobs, their PDFs and payments.",
  icon: "invoicing",
  group: "workflow",
  order: 70,
  roles: ["admin", "reviewer"],
  Page: InvoicingPage,
};
