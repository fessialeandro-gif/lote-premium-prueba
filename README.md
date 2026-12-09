# Lote Premium · gestión de planta en la nube

Es el mismo programa que la versión común, pero los datos se guardan en la nube (Netlify Blobs).
Por eso varias computadoras y celulares pueden usarlo a la vez.

## Cómo está armado

```
public/                    el programa (lo que ve el cliente)
  index.html
  manifest.webmanifest     para instalarlo como app en el celular o la compu
  icon.svg, icon-192.png, icon-512.png
netlify/functions/
  api.mjs                  el servidor: ingreso, usuarios y guardado de datos
  backup-diario.mjs        copia automática todas las noches (guarda 30 días)
netlify.toml               configuración de Netlify
package.json               dependencia: @netlify/blobs
dev/                       para probar en tu Mac (no se publica)
```

- **Ingreso.** Las contraseñas se verifican en el servidor. Las claves nunca bajan a los equipos.
- **Guardado.** Cada cambio se sube solo, en menos de un segundo. Se envía solo lo que cambió.
- **Puntito de color.** Sobre la inicial del usuario hay un punto:
  - verde: guardado;
  - amarillo: guardando;
  - rojo: sin internet. Se puede seguir trabajando y los cambios se suben solos cuando vuelve la conexión.
- **Actualización.** Cada equipo trae lo nuevo de los demás cada 60 segundos mientras se usa. Si nadie toca nada durante 3 minutos, pasa a consultar cada 3 minutos para ahorrar créditos. Apenas alguien toca la pantalla o vuelve a la pestaña, trae lo nuevo al instante y vuelve al ritmo de 60 segundos. Con la ventana minimizada no consulta.
- **Dos equipos a la vez.** Si dos equipos cargan un pedido con el mismo número, el servidor le da el número siguiente a uno de los dos. Así nunca se repiten pedidos, remitos, facturas ni compras.
- **Copias.** Todas las noches se guarda una copia completa, y se conservan los últimos 30 días. Se descargan desde **Ajustes → Ver copias automáticas**.
- **Pruebas.** Las versiones de prueba (branch deploys) usan otros datos ("lote-prueba"). Probar nunca toca los datos del cliente.

---

## 1. Subirlo a GitHub (Terminal de Mac)

1. Creá un repositorio **privado** en github.com llamado `lote-premium`, vacío: sin README ni .gitignore.
2. Descomprimí el zip, por ejemplo en `~/Proyectos/lote-premium`.
3. Abrí Terminal y corré estos comandos (cambiá `TU-USUARIO` por tu usuario de GitHub):

```bash
cd ~/Proyectos/lote-premium
git init
git add .
git commit -m "Lote Premium: versión en la nube"
git branch -M main
git remote add origin https://github.com/TU-USUARIO/lote-premium.git
git push -u origin main
```

## 2. Conectarlo a la cuenta nueva de Netlify

1. Entrá a la cuenta nueva y elegí **Add new project → Import an existing project → GitHub**. Elegí `lote-premium`.
2. En la configuración no cambies nada; Netlify la lee de `netlify.toml`:
   - Build command: vacío.
   - Publish directory: `public`.
   - Functions: `netlify/functions`.
3. **Deploy**. Cuando termine, abrí la dirección que te da (por ejemplo `algo.netlify.app`).
4. *(Recomendado)* Agregá una clave propia para firmar las sesiones:
   1. En Terminal corré `openssl rand -hex 32` y copiá el resultado.
   2. En Netlify andá a **Project configuration → Environment variables → Add a variable**.
   3. Poné como nombre `LOTE_SECRET` y como valor lo que copiaste.
   4. Volvé a publicar con **Deploys → Trigger deploy**.

   Si no la ponés, el servidor genera una sola vez y la guarda. Ojo: si la cambiás más adelante, se cierran todas las sesiones.
5. Opcional: en **Domain management** cambiá el nombre del sitio o conectá un dominio propio.

## 3. Primer uso

1. Abrí la dirección. Vas a ver **Creá el usuario administrador**.
2. Guardá el **código de recuperación**: sirve si el administrador se olvida la contraseña.
3. Desde **Usuarios** creás a los operadores, cada uno con su usuario y contraseña.
4. Para instalarlo como app en la compu o el celular, tocá el ícono de **descarga** que está al lado de tu nombre: en Chrome, Edge y Android instala con un clic; en Safari y iPhone muestra los pasos.

## 4. Pasar los datos del cliente desde la versión común

1. En la versión común: **Ajustes → Descargar backup**.
2. En Premium, entrá como administrador y andá a **Ajustes → Restaurar backup**. Elegí ese archivo.
3. Todo sube a la nube: materias primas, fórmulas, pedidos, clientes, proveedores, cobros, movimientos y registro.

Si el backup tiene usuarios, también suben con **sus mismas contraseñas**, y reemplazan al administrador que creaste en el paso 3. El sistema te pide ingresar de nuevo: entrá con el usuario de siempre del cliente.

## 5. Hacer cambios sin tocar los datos del cliente

1. Trabajá en una rama de prueba:

   ```bash
   git checkout -b prueba
   # ...cambios...
   git add . && git commit -m "Cambio X" && git push -u origin prueba
   ```

2. En Netlify activá las branch deploys en **Project configuration → Build & deploy → Branches and deploy contexts**. En **Branch deploys** elegí **Let me add individual branches** y agregá `prueba`.
3. La versión de prueba queda en `prueba--NOMBRE-DEL-SITIO.netlify.app`, con datos aparte.
4. Las branch deploys no gastan créditos. Cada publicación a producción gasta 15.
5. Cuando esté bien, pasalo a producción:

   ```bash
   git checkout main && git merge prueba && git push
   ```

## 6. Probarlo en tu Mac (opcional)

Necesitás Node 18 o más nuevo (`node -v`).

```bash
npm install
npm run dev        # abre en http://localhost:8888 con datos locales en .blobs-local/
npm run test:api   # pruebas del servidor (con npm run dev corriendo en otra ventana)
```

## Consumo estimado (plan gratis, 300 créditos por mes)

Cada equipo en uso consulta cada 60 segundos (cada 3 minutos si está quieto), y solo baja lo que cambió.

Para una planta con 3 o 4 equipos trabajando en horario laboral, más algunas publicaciones por mes, el gasto queda muy por debajo del límite.

Lo podés ver en **Usage & billing**.
