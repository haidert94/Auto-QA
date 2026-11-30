import localFont from 'next/font/local';
import './_comercial/commercial.css';
import './_estilos/style.css';
import './_estilos/project-detail.css';
import './_estilos/scenario-workspace.css';
import './_estilos/automation-workspace.css';
import './_estilos/run-report.css';
import './_estilos/quality-workspace.css';

const geist = localFont({
  src: './fonts/geist.woff2',
  variable: '--landing-geist',
  weight: '400 800',
  display: 'swap',
});
const jetBrainsMono = localFont({
  src: './fonts/jetbrains-mono.woff2',
  variable: '--landing-mono',
  weight: '400 600',
  display: 'swap',
});

export const metadata = { title: 'AutoQA', description: 'Plataforma de pruebas automatizadas' };

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="es" className={geist.variable + ' ' + jetBrainsMono.variable}>
    <body><main>{children}</main></body>
  </html>;
}
