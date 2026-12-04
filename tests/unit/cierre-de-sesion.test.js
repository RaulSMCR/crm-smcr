import { describe, expect, it } from "vitest";
import { marcaDeCobro, resumenDeCierre } from "@/lib/cierre-de-sesion";

describe("resumenDeCierre", () => {
  it("con el saldo enviado dice el monto y que la factura sale al pagar", () => {
    const r = resumenDeCierre({
      envio: { estado: "ENLACE_ENVIADO", amount: 15000 },
      paymentStatus: "PARTIALLY_PAID",
      facturas: [{ invoiceNumber: "0226", feStatus: "ACCEPTED" }],
    });
    expect(r.tipo).toBe("success");
    expect(r.texto).toContain("₡15");
    expect(r.texto).toContain("la factura se emite sola");
    expect(r.texto).toContain("Factura 0226 (aceptada por Hacienda)");
  });

  it("pagada con factura nombra cada factura", () => {
    const r = resumenDeCierre({
      envio: { estado: "PAGADA" },
      paymentStatus: "PAID",
      facturas: [
        { invoiceNumber: "0226", feStatus: "ACCEPTED" },
        { invoiceNumber: "0230", feStatus: "PENDING" },
      ],
    });
    expect(r.texto).toContain("pagada");
    expect(r.texto).toContain("Factura 0230 (en trámite ante Hacienda)");
  });

  it("pagada sin factura es un error visible", () => {
    expect(resumenDeCierre({ paymentStatus: "PAID", facturas: [] }).tipo).toBe("error");
  });

  it("un fallo del cobro no se presenta como éxito", () => {
    expect(resumenDeCierre({ envio: { estado: "FALLO" } }).tipo).toBe("error");
    expect(resumenDeCierre({ envio: null }).tipo).toBe("error");
  });

  it("el cobro fuera de ONVO pide registrar el pago", () => {
    const r = resumenDeCierre({ envio: { estado: "FUERA_DE_ONVO" } });
    expect(r.tipo).toBe("info");
    expect(r.texto).toContain("registrá el pago");
  });
});

describe("marcaDeCobro", () => {
  it("no marca citas que no están completadas", () => {
    expect(marcaDeCobro({ status: "CONFIRMED", paymentStatus: "UNPAID" })).toBeNull();
  });

  it("completada sin pagar espera el saldo", () => {
    expect(marcaDeCobro({ status: "COMPLETED", paymentStatus: "PARTIALLY_PAID" }).tipo).toBe("warning");
  });

  it("pagada muestra sus facturas, y sin ellas avisa", () => {
    const conFactura = marcaDeCobro({
      status: "COMPLETED",
      paymentStatus: "PAID",
      invoices: [{ invoiceNumber: "0230", feStatus: "ACCEPTED" }],
    });
    expect(conFactura).toEqual({ texto: "Factura 0230 (aceptada por Hacienda)", tipo: "success" });
    expect(marcaDeCobro({ status: "COMPLETED", paymentStatus: "PAID", invoices: [] }).tipo).toBe("error");
  });
});
