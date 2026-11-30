#!/usr/bin/env python3
"""
VERIFICAR-ARRANQUE.py — La verdad del workspace, medida en el momento.

Universal: funciona en CUALQUIER workspace con git.
No modifica nada. Solo lee.

Ejecutar: python3 VERIFICAR-ARRANQUE.py
    Desde la raiz del workspace.

Salida: estado del repo + PROMPT DE RELEVO listo para copiar.

CODIGOS DE SALIDA:
    0  no hay FALLA
    1  hay al menos una FALLA
    2  no se encontro la raiz del repo (falta .git)
"""

import os
import re
import subprocess
import sys
import time

RAIZ = os.getcwd()
RAMA = "main"

def git(*args):
    """Ejecuta git -C <RAIZ> <args>. Devuelve (returncode, stdout, stderr)."""
    try:
        r = subprocess.run(["git", "-C", RAIZ] + list(args), capture_output=True, text=True, timeout=30)
        return r.returncode, r.stdout.strip(), r.stderr.strip()
    except Exception as e:
        return 1, "", str(e)

def leer(ruta):
    """Lee un archivo, devuelve texto o None si no existe."""
    try:
        with open(ruta, "r", encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return None

def _m(e, et, d):
    """Imprime una linea marcada."""
    p = {"OK": "[ OK ]  ", "FALLA": "[FALLA] ", "AVISO": "[AVISO] "}.get(e, "")
    b = p + et[:34].ljust(34)
    print(b + "." * max(1, 54 - len(b)) + " " + d)

def main():
    print()
    r = []  # (estado, etiqueta, detalle)

    def a(e, et, d):
        r.append((e, et, d))
        _m(e, et, d)

    # 0. Verificar .git
    if not os.path.isdir(os.path.join(RAIZ, ".git")):
        print("[FALLA] NO ES UN REPO GIT — ejecuta: git init")
        return 2

    # 1. Rama actual
    rc, br, _ = git("rev-parse", "--abbrev-ref", "HEAD")
    if rc != 0 or br == "HEAD":
        a("FALLA", "rama actual", "detached HEAD o error git")
        br = "(desconocida)"
    else:
        a("OK", "rama actual", br)

    # 2. HEAD
    rc, hd, _ = git("rev-parse", "--short", "HEAD")
    sha = hd if rc == 0 and hd else "(error git)"
    a("OK" if rc == 0 else "FALLA", "HEAD", sha)

    # 3. origin/main (o rama principal si no existe main)
    rc, om, _ = git("rev-parse", "--verify", "--quiet", "origin/" + RAMA)
    if rc == 0 and om:
        a("OK", "origin/main", om[:7])
    else:
        # Intentar origin/master si no hay origin/main
        rc2, om2, _ = git("rev-parse", "--verify", "--quiet", "origin/master")
        if rc2 == 0 and om2:
            a("AVISO", "origin/master", om2[:7] + " (no existe origin/main)")
            om = om2
        else:
            a("AVISO", "origin/main", "no existe en el remoto (primer push pendiente)")
            om = ""

    # 4. Raiz del repo
    rc, rcmd, _ = git("rev-parse", "--show-toplevel")
    if rc == 0 and rcmd == RAIZ:
        a("OK", "raiz", "cwd es raiz del repo")
    elif rc == 0:
        a("AVISO", "raiz", "cwd: " + RAIZ + ", raiz: " + rcmd)
    else:
        a("FALLA", "raiz", "git rev-parse fallo")

    # 5. Arbol limpio
    rc, st, _ = git("status", "--porcelain")
    if rc != 0:
        a("AVISO", "arbol", "git status fallo")
    elif not st:
        a("OK", "arbol limpio", "sin cambios sin commitear")
    else:
        s = [l for l in st.splitlines() if l.strip()]
        a("FALLA", "arbol", str(len(s)) + " archivo(s) sin commitear")
        for l in s[:10]:
            a("AVISO", "", l.strip())
        if len(s) > 10:
            a("AVISO", "", "... y " + str(len(s) - 10) + " mas")

    # 6. Contiene main (solo si existe origin/main)
    si_main = False
    if om:
        rc1, _, _ = git("merge-base", "--is-ancestor", "origin/main", "HEAD")
        if rc1 == 0:
            a("OK", "contiene main", "0 commits de retraso")
            si_main = True
        else:
            rc2, out2, _ = git("rev-list", "--count", "HEAD..origin/main")
            try:
                n = int(out2)
            except:
                n = 0
            a("FALLA", "contiene main", str(n) + " commit(s) por detras")

    # 7. Actualizado con origin
    if br and br not in ("(desconocida)", "HEAD", "detached"):
        rc1, of, _ = git("rev-list", "--count", "HEAD..origin/" + br)
        rc2, os2, _ = git("rev-list", "--count", "origin/" + br + "..HEAD")
        if rc1 == 0 and rc2 == 0:
            try:
                f1, f2 = int(of), int(os2)
                if f1 > 0:
                    a("FALLA", "actualizado", str(f1) + " commit(s) por detras de origin/" + br)
                elif f2 > 0:
                    a("AVISO", "actualizado", str(f2) + " commit(s) sin push")
                else:
                    a("OK", "actualizado", "al dia con origin/" + br)
            except:
                a("AVISO", "actualizado", "error calculo")

    # 8. Commits propios sobre main
    if om:
        rc, own, _ = git("rev-list", "--count", "origin/main..HEAD")
        a("OK" if rc == 0 else "AVISO", "commits sobre main", own or "0")

    # 9. Archivos principales (detectar automaticamente)
    archivos = [f for f in os.listdir(RAIZ) if os.path.isfile(os.path.join(RAIZ, f))]
    nombres = set(archivos)
    principales = []
    # Buscar documentos principales comunes
    docs = ["README.md", "README", "LICENSE", "AGENTS.md", "CONTRIBUTING.md", ".gitignore"]
    for d in docs:
        if d in nombres:
            principales.append(d)
    # Archivos de codigo mas comunes
    codigos = ["main.py", "index.js", "app.py", "package.json", "setup.py", "Cargo.toml", "go.mod", "Gemfile", "build.gradle"]
    for c in codigos:
        if c in nombres:
            principales.append(c)
    # Si la rama es main, verificar que main.py o index.js existan
    if br in ("main", "master"):
        if not principales:
            a("AVISO", "archivos principales", "no detecto archivos principales")
        else:
            a("OK", "archivos principales", ", ".join(principales[:5]) + (" ..." if len(principales) > 5 else ""))
    else:
        a("OK", "archivos principales", str(len(principales)) + " detectados")

    # 10. Archivos sin trackear
    if st:
        sin_track = [l for l in st.splitlines() if l.startswith("??")]
        if sin_track:
            a("AVISO", "sin trackear", str(len(sin_track)) + " archivo(s)")
            for l in sin_track[:5]:
                a("AVISO", "", l.strip()[2:])
    else:
        a("OK", "sin trackear", "0")

    # 11. Archivos sospechosos (credenciales, tmp, etc)
    sospechosos = []
    for d in os.listdir(RAIZ):
        path = os.path.join(RAIZ, d)
        if os.path.isfile(path):
            dn = d.lower()
            if any(x in dn for x in [".env", ".secret", "password", "cred", "token", "key"]):
                sospechosos.append(d)
            elif any(x in dn for x in [".tmp", ".bak", "~$", ".swp", ".partial"]):
                sospechosos.append(d)
    if sospechosos:
        a("FALLA", "archivos sospechosos", "posibles credenciales o temporales: " + ", ".join(sospechosos[:5]))
    else:
        a("OK", "archivos sospechosos", "0 (bien)")

    # 12. Remote origin
    rc, url, _ = git("remote", "get-url", "origin")
    if rc == 0 and url:
        m = re.search(r"(github|gitlab|bitbucket).com", url)
        if m:
            a("OK", "remote origin", url.split(":")[-1].split("/")[-1] if ":" in url else url)
        else:
            a("AVISO", "remote origin", "no github/gitlab/bitbucket: " + url[:60])
    else:
        a("AVISO", "remote origin", "no configurado (git remote add origin <url>)")

    # Resumen final
    ok_n = sum(1 for e, _, _ in r if e == "OK")
    av_n = sum(1 for e, _, _ in r if e == "AVISO")
    fa_n = sum(1 for e, _, _ in r if e == "FALLA")
    print("")
    print("RESULTADO: " + str(ok_n) + " OK, " + str(av_n) + " AVISOS, " + str(fa_n) + " FALLAS")
    print("")

    if fa_n > 0:
        print("=" * 72)
        print(" !!! HAY FALLAS — NO TRABAJAR HASTA CORRIGIRLAS !!!")
        print("=" * 72)
        print("")

    # ================================================================
    # PROMPT DE RELEVO (lo que se pega en la siguiente sesion)
    # ================================================================
    print("=" * 72)
    print(" PROMPT DE RELEVO (copiar y pegar al siguiente agente)")
    print("=" * 72)

    fecha = time.strftime("%Y-%m-%d")
    st2 = st  # reutilizar para no recomputar

    # Detectar si hay archivos sin trackear
    sin_t = [l for l in (st or "").splitlines() if l.startswith("??")]
    modif = [l for l in (st or "").splitlines() if l.strip() and not l.startswith("??") and not l.startswith("R ")]

    ot = "limpio" if not st else str(len([l for l in st.splitlines() if l.strip()])) + " cambios sin commitear"
    ot2 = "(n/d)" if not om else om[:7]

    print(f"""Nueva sesion del workspace ({RAIZ}).

**VERIFICACION OBLIGATORIA AL ARRANCAR:**
  cd {RAIZ}
  python3 VERIFICAR-ARRANQUE.py
  → Debe dar: OK en rama, HEAD, arbol limpio, origin/main.
  → Si tiene FALLA: DETENERSE, NO trabajar hasta corregir.

Estado medido el {fecha}:
  rama            : {br}
  HEAD            : {sha}
  origin/main     : {ot2}
  arbol           : {ot}

**ARCHIVOS SIN COMMITEAR (si los hay):**
""")

    if modif:
        for l in modif[:5]:
            print("  " + l.strip())
    if sin_t:
        for l in sin_t[:5]:
            print("  [??] " + l.strip()[2:])

    print("""
**ARCHIVOS SIN TRACKER (nuevos, no git):**
""")

    if sin_t:
        for l in sin_t[:5]:
            print("  " + l.strip()[2:])
    else:
        print("  (ninguno)")

    print("""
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

""")

    print("=" * 72)

    return 0 if fa_n == 0 else 1


if __name__ == "__main__":
    sys.exit(main())