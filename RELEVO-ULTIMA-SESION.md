# RELEVO — Sesión cerrada (Protocolo de Continuidad)

**Workspace:** `/home/avelis/consutasas`
**Fecha de cierre:** 2026-11-30
**Rama:** `feat/ledger-casos`

---

## PROMPT DE RELEVO (copiar y pegar al siguiente agente)

```
Nueva sesion del workspace (/home/avelis/consutasas).

**VERIFICACION OBLIGATORIA AL ARRANCAR:**
  cd /home/avelis/consutasas
  python3 VERIFICAR-ARRANQUE.py
  → Debe dar: OK en rama, HEAD, arbol limpio, origin/main.
  → Si tiene FALLA: DETENERSE, NO trabajar hasta corregir.

Estado medido el 2026-11-30:
  rama            : feat/ledger-casos
  HEAD            : b1254b9
  origin/main     : 8efdd2b
  arbol           : limpio

**ARCHIVOS SIN COMMITEAR (si los hay):**


**ARCHIVOS SIN TRACKER (nuevos, no git):**

  (ninguno)

**ARCHIVOS SOSPECHOSOS (credenciales/tmp):**
  (verificar con el script — si hay, eliminar o añadir a .gitignore)

**Siguiente paso:**
  Ver el historico de git: git log --oneline -20
  Elegir el proximo paso segun el contexto.
  Si este workspace tiene un archivo RELEVO-ULTIMA-SESION.md, leerlo primero.

**Reglas de trabajo:**
  1. Una instruccion por turno.
  2. Formato de 5 partes (verificacion, informe, instruccion, prueba, reporte).
  3. Sin datos de memoria: siempre medir con el verificador.
  4. Un solo escritor por workspace.
  5. Si algo no encaja: DETENERSE.
  6. Nunca fabricar datos.
  7. El prompt de relevo es la autoridad al arrancar.
  8. Al cerrar: ejecutar el script, copiar el PROMPT DE RELEVO tal cual, git push origin main.
  9. Nunca commitear credenciales.
  10. Todo el SQL lo ejecuta el usuario.

**Datos criticos (NO compartir):**
  - Revisar si hay .env, .secret, .token, etc. en el workspace.
  - Si los hay: chmod 600, añadir a .gitignore, NUNCA commitear.

**Cierre de sesion anterior:**
  Si existe RELEVO-ULTIMA-SESION.md, ese es el estado certificado.
  Si no existe, el estado actual (medido por el script) es el unico.
```

---

## Contexto del Proyecto

### ConsuTasas — Calculadora de Tasas de Cambio (Venezuela)

Aplicación web offline-first para cálculo de tasas de cambio, registro de operaciones y balance.

### Estado actual del desarrollo

**Feature activa:** `feat/ledger-casos` (ya mergeada a `main`)

#### Lo que funciona en producción (https://afvelis.github.io/consutasas/):
- ✅ Calculadora principal (USD → VES con tasas Binance, BCV, EUR)
- ✅ Modal de confirmación con `showConfirmDialog()`
- ✅ Formateo de decimales con punto (`fmtEN()`)
- ✅ Overlay blur/lock al abrir modal (`#modal-overlay`)
- ✅ Botón "Iniciar nueva operación" (resetea todo)
- ✅ Auto-refresh de tasas cada 60s
- ✅ Cache-busting MD5 para CSS y JS (`build.sh`)
- ✅ `app.js` carga `tasas.js` dinámicamente
- ✅ 43 tests pasando

#### Problema pendiente (NO resuelto):
- ❌ El sitio en vivo muestra **error 500** — el CDN/navegador sirve una versión cacheada antigua donde `app.min.js` no coincide con lo que referencia `index.html`, o `engine.js` (68KB) no se carga correctamente.
- `gh-pages` tiene `app.min.js` con hash `0b8c57c293fd5d82f904742038d76657` y `engine.js` correcto.
- El navegador/CDN de GitHub Pages parece servir una versión cacheada obsoleta.
- **Causa probable:** `build.sh` renombra archivos con hash MD5 pero hay discrepancia entre `dist/` y `dist/index.html`, o GitHub Pages cachea agresivamente.

### Comandos críticos
```bash
cd /home/avelis/consutasas/webapp && ./build.sh   # regenera dist/
node test/run-tests.js                            # 43/43 OK
python3 VERIFICAR-ARRANQUE.py                     # verificador protocolo
```

### Branches
| Rama | Estado |
|------|--------|
| `feat/ledger-casos` | HEAD actual (14 commits sobre main) |
| `main` | Mergeado, base |
| `gh-pages` | Deploy (último `2dc8acd`, necesita re-deploy para invalidar caché) |

### Archivos modificados recientemente
- `webapp/assets/app.js` — lógica principal, modal, fmtEN, bindConfirmDialog
- `webapp/assets/styles.css` — overlay blur, modal, input styles
- `webapp/assets/tasas.js` — VES Binance, VES BCV, VES EUR
- `webapp/index.html` — event delegation, data attributes
- `webapp/build.sh` — hash MD5 para CSS y JS cache-busting
- `webapp/dist/index.html` — HTML generado
- `BITACORA.md` — historial
- `VERIFICAR-ARRANQUE.py` — nuevo, verificador protocolo
- `RELEVO-ULTIMA-SESION.md` — nuevo, este documento

### Próximos pasos recomendados
1. Ejecutar `python3 VERIFICAR-ARRANQUE.py` y verificar 0 FALLAS.
2. Investigar el problema de caché/500 en producción:
   - Verificar que `build.sh` produce nombres consistentes en `dist/` y `dist/index.html`.
   - Forzar un nuevo commit mínimo para invalidar caché CDN.
   - Hacer `git push origin gh-pages` forzado.  ⚠️ DESACTUALIZADO (pre-migración): ver Fase C de PROTOCOLO-CONSUTASAS.md; ya no se pushea a gh-pages.
3. Una vez resuelto el 500: probar en navegador incógnito.
4. Validar Task 5/5: Balance y Histórico (pendiente).
5. Tests manuales per PROTOCOLO-CONSUTASAS §4.

---

**Fin del documento de relevo.**