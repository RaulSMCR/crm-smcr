# Revisión de seguridad del CRM

18 de diciembre de 2026 · Cambios locales sobre `main` desde `129a3e1`, sin desplegar.

La revisión se hizo sin el aviso original de Dot. Cubre el código y la configuración indicados abajo. No permite determinar si hubo accesos indebidos en el pasado.

## Riesgos atendidos

| Área | Hallazgo y corrección |
| --- | --- |
| Acceso | El rol del JWT podía seguir vigente después de un cambio en la cuenta. El servidor contrasta el rol, la versión de sesión y la aprobación e identidad del perfil profesional. Servicios y blog administrativo vuelven a comprobar el rol antes de consultar datos. |
| Sesión | La cookie de vista administrativa y la sesión tienen validaciones distintas. Se eliminó la clave de reserva y se exige una clave configurada de al menos 32 caracteres en todos los entornos. Las sesiones antiguas que carezcan de los campos exigidos requieren volver a ingresar. |
| Contraseñas y correo | Los cambios comprueban que la cuenta y el enlace sigan vigentes al escribir. Cambiar la contraseña anula enlaces pendientes. La API de verificación confirma el correo y deja el inicio de sesión al formulario de ingreso. |
| Google Calendar | La autorización emplea estado vinculado a la sesión y PKCE con una cookie temporal de diez minutos. Se bloquean cambios desde «ver como». La lista administrativa de citas ya no solicita la credencial de Google. La URL de retorno se conserva. |
| Archivos y seguros | Se rechazan rutas ambiguas antes de autorizar. Las redirecciones firmadas se sirven sin caché. Los errores de carga son genéricos. Una plantilla solo hace avanzar los trámites del profesional correspondiente. |
| Privacidad | Se validan los destinos después del ingreso. Los enlaces de cuenta se sirven sin referencia de origen. Se limita la captura de la URL a parámetros UTM, y la carga de nuevas etiquetas de medición a páginas públicas con consentimiento. La política de marcos permite únicamente el mismo origen. |

## Dependencias y verificación

Se actualizó Next.js de 16.2.10 a 16.5.3 junto con paquetes de XML, firma, validación y herramientas de desarrollo. Los avisos comparan versiones. Por ejemplo, el [aviso sobre ImageResponse](https://github.com/advisories/GHSA-vcvr-r3jv-pc5j) requiere determinadas entradas SVG y la presencia de la función por sí sola no acredita exposición.

Se sincronizó el `package-lock.json` existente con npm por autorización puntual. El proyecto continúa usando pnpm sin migración. El análisis de npm del lockfile y la comparación de versiones instaladas con los avisos del registro público terminaron sin coincidencias. La instalación simulada de npm aceptó el lockfile. La instalación local de pnpm puede resolver otras versiones dentro de los rangos declarados.

| Comprobación | Resultado |
| --- | --- |
| `pnpm run lint` | Sin errores. Un aviso sobre navegación en `ProfessionalHubEditor.js`. |
| `pnpm test --maxWorkers=2` | 1890 pruebas aprobadas y 37 omitidas. Las omitidas requieren un catálogo, comprobantes de referencia, servicios de prueba o una base de pagos preparada. |
| `pnpm run build` | 53 páginas generadas con tablas vacías en PostgreSQL local. Next.js advierte sobre la futura sustitución de middleware por proxy. Este artefacto es solo para pruebas. |
| Supabase | En consultas de metadatos de solo lectura, las 67 tablas públicas tenían RLS y no había políticas en ese esquema. Los seis contenedores privados revisados estaban marcados como privados. No se encontraron políticas de objetos para los roles anon, authenticated o public. |

No se cambiaron el esquema, las migraciones, los datos reales ni las integraciones de modelos. El proyecto carece de script de typecheck.

## Antes de publicar

Validar en un entorno de prueba el ingreso con los tres roles, los enlaces recibidos por correo, la reconexión de Calendar y la descarga de documentos con cuentas distintas. Comprobar también la medición al navegar entre páginas públicas y privadas, ya que los scripts cargados antes de una navegación interna pueden seguir activos. Las pruebas de los flujos externos usaron simulaciones. La revisión de metadatos de Supabase no sustituye una prueba de permisos con cada identidad.
