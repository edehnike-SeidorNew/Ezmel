import { MUTUANTE_INFO } from "@/lib/data/contratoFijo";

function Linea({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="text-sm font-medium leading-snug text-slate-900">{children}</dd>
    </div>
  );
}

/** Primer bloque de la página: quiénes somos. Compacto para no empujar el resto hacia abajo. */
export function DatosEzmel() {
  return (
    <section aria-labelledby="ezmel-titulo" className="overflow-hidden rounded-2xl border border-brand-border bg-white">
      <div className="bg-gradient-to-br from-[#237082] to-[#1a5f6f] px-4 py-3.5 text-white sm:px-6 sm:py-4">
        <h1 id="ezmel-titulo" className="text-xl font-bold leading-tight sm:text-2xl">
          Pedí tu préstamo con EzMel
        </h1>
        <p className="mt-1 text-[13px] leading-snug text-white/90 sm:text-sm">
          Mirá los requisitos, simulá tu cuota y conocé el cronograma de pagos antes de avanzar.
        </p>
      </div>

      <dl className="grid gap-x-8 gap-y-2 px-4 py-3 sm:grid-cols-2 sm:px-6">
        <Linea label="Empresa">
          {MUTUANTE_INFO.nombreComercial}
          <span className="block text-xs font-normal text-slate-600">
            {MUTUANTE_INFO.razonSocial} · CUIT {MUTUANTE_INFO.cuit}
          </span>
        </Linea>
        <Linea label="Domicilio">Zufriategui 834, local 9, Ituzaingó - Provincia de Buenos Aires</Linea>
      </dl>
    </section>
  );
}
