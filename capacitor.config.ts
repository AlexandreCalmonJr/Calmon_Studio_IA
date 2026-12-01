export interface CapacitorConfigPreview {
  appId: string;
  appName: string;
  webDir: string;
  bundledWebRuntime?: boolean;
  server?: {
    androidScheme?: 'https' | 'http';
    cleartext?: boolean;
    url?: string;
  };
  plugins?: {
    CapacitorHttp?: {
      enabled: boolean;
    };
    LocalNotifications?: {
      smallIcon?: string;
      iconColor?: string;
    };
  };
}

/**
 * Configuração oficial Capacitor para empacotar o Calmon Companion em APK Android / iOS
 * sem alterar o código React existente (`npx cap sync android` após `npm run build`).
 */
const config: CapacitorConfigPreview = {
  appId: 'com.calmon.companion',
  appName: 'Calmon Companion',
  webDir: 'dist',
  bundledWebRuntime: false,
  server: {
    androidScheme: 'https',
    cleartext: true,
  },
  plugins: {
    CapacitorHttp: {
      enabled: true,
    },
    LocalNotifications: {
      iconColor: '#10B981',
    },
  },
};

export default config;
