import { Component, NgZone, OnDestroy, inject, signal } from '@angular/core';
import { IonHeader, IonToolbar, IonTitle, IonContent, IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonButton, IonItem, IonInput } from '@ionic/angular';
import { Capacitor, PluginListenerHandle } from '@capacitor/core';
import { Geolocation, Position } from '@capacitor/geolocation';
import { Motion } from '@capacitor/motion';
import * as L from 'leaflet';

@Component({
  selector: 'app-home',
  imports: [IonHeader, IonToolbar, IonTitle, IonContent, IonCard, IonCardHeader, IonCardTitle, IonCardContent, IonButton, IonItem, IonInput],
  template: `
<ion-header><ion-toolbar color="primary"><ion-title>Ubicación y sensores</ion-title></ion-toolbar>
  @if (error()) {
    <ion-toolbar color="danger"><p style="margin: 8px 16px">{{ error() }}</p></ion-toolbar>
  }
</ion-header>
<ion-content>
  <ion-card>
    <ion-card-header><ion-card-title>Mi ubicación</ion-card-title></ion-card-header>
    <ion-card-content>
      <p>Latitud: {{ pos()?.coords?.latitude?.toFixed(6) ?? '—' }}</p>
      <p>Longitud: {{ pos()?.coords?.longitude?.toFixed(6) ?? '—' }}</p>
      <p>Precisión: {{ pos() ? pos()!.coords.accuracy.toFixed(1) + ' m' : '—' }}</p>
      <ion-button expand="block" (click)="obtener()">Obtener ubicación</ion-button>
    </ion-card-content>
  </ion-card>

  <div id="mapa"></div>

  <ion-card>
    <ion-card-header><ion-card-title>Rastreo continuo</ion-card-title></ion-card-header>
    <ion-card-content>
      <p>{{ rastreando() ? 'Rastreando. Lecturas: ' + lecturas() : 'Detenido' }}</p>
      @for (h of historial(); track $index) { <p>{{ h }}</p> }
      <ion-button expand="block" [color]="rastreando() ? 'danger' : 'success'" (click)="alternarRastreo()">
        {{ rastreando() ? 'Detener rastreo' : 'Iniciar rastreo' }}
      </ion-button>
    </ion-card-content>
  </ion-card>

  <ion-card>
    <ion-card-header><ion-card-title>Geofencing (Haversine)</ion-card-title></ion-card-header>
    <ion-card-content>
      <ion-item><ion-input label="Radio (metros)" type="number" [value]="radio()" (ionInput)="cambiarRadio($event)"></ion-input></ion-item>
      <ion-button expand="block" (click)="fijarCentro()">Fijar centro en mi posición</ion-button>
      <p>{{ estadoZona() }}</p>
      <p>{{ prueba() || 'Toca el mapa para probar si un punto está dentro de la zona.' }}</p>
    </ion-card-content>
  </ion-card>

  <ion-card [color]="agitado() ? 'warning' : undefined">
    <ion-card-header><ion-card-title>Acelerómetro</ion-card-title></ion-card-header>
    <ion-card-content>
      <p>X: {{ acel().x.toFixed(2) }} | Y: {{ acel().y.toFixed(2) }} | Z: {{ acel().z.toFixed(2) }}</p>
      <p>{{ agitado() ? '¡Movimiento brusco detectado!' : 'Agita el teléfono.' }}</p>
      <ion-button expand="block" (click)="alternarSensor()">{{ sensorActivo() ? 'Detener sensor' : 'Activar sensor' }}</ion-button>
    </ion-card-content>
  </ion-card>
</ion-content>`,
  styles: [`#mapa { height: 320px; margin: 0 10px; border-radius: 8px; }`],
})
export class HomePage implements OnDestroy {
  private zone = inject(NgZone);

  pos = signal<Position | null>(null);
  error = signal('');
  rastreando = signal(false);
  lecturas = signal(0);
  historial = signal<string[]>([]);
  radio = signal(100);
  estadoZona = signal('Sin zona definida.');
  prueba = signal('');
  acel = signal({ x: 0, y: 0, z: 0 });
  agitado = signal(false);
  sensorActivo = signal(false);

  private mapa?: L.Map;
  private marcador?: L.CircleMarker;
  private circulo?: L.Circle;
  private centro?: L.LatLng;
  private watchId?: string;
  private sensor?: PluginListenerHandle;
  private opciones = { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 };

  ionViewDidEnter() {
    if (this.mapa) return;
    this.mapa = L.map('mapa').setView([18.4861, -69.9312], 13);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(this.mapa);
    this.mapa.on('click', (e: L.LeafletMouseEvent) => this.zone.run(() => this.probarPunto(e.latlng)));
    setTimeout(() => this.mapa!.invalidateSize(), 300);
  }

  private async permisoConcedido() {
    this.error.set('');
    if (!Capacitor.isNativePlatform()) return true; // el navegador pide el permiso solo
    let p = await Geolocation.checkPermissions(); // falla si el GPS está apagado
    if (p.location !== 'granted') p = await Geolocation.requestPermissions();
    if (p.location === 'granted') return true;
    this.error.set(p.coarseLocation === 'granted'
      ? 'Solo diste ubicación aproximada. Activa "Ubicación precisa" en los ajustes de la app.'
      : 'Permiso denegado. Actívalo en Ajustes > Aplicaciones > Permisos > Ubicación.');
    return false;
  }

  private manejarError(e: any) {
    const c = String(e?.code ?? '');
    let texto = 'Sin señal GPS. Sal a un lugar abierto e intenta otra vez.';
    if (c === '1' || c.endsWith('0003')) texto = 'Permiso de ubicación denegado. Actívalo en los ajustes.';
    else if (/000[79]|001[67]/.test(c) || /not enabled|disabled/i.test(e?.message)) texto = 'El GPS está desactivado. Enciende la ubicación del teléfono.';
    else if (c === '3' || c.endsWith('0010')) texto = 'Se agotó el tiempo sin señal GPS. Sal a un lugar abierto.';
    this.error.set(texto);
  }

  async obtener() {
    try {
      if (!(await this.permisoConcedido())) return;
      this.actualizar(await Geolocation.getCurrentPosition(this.opciones));
    } catch (e) { this.manejarError(e); }
  }

  async alternarRastreo() {
    if (this.rastreando()) return this.detenerRastreo();
    try {
      if (!(await this.permisoConcedido())) return;
      this.rastreando.set(true);
      this.lecturas.set(0);
      this.watchId = await Geolocation.watchPosition(this.opciones, (p, e) => this.zone.run(() => {
        if (e || !p) return this.manejarError(e);
        this.error.set('');
        this.actualizar(p);
        this.lecturas.update(n => n + 1);
        const linea = `${new Date().toLocaleTimeString()}: ${p.coords.latitude.toFixed(5)}, ${p.coords.longitude.toFixed(5)}`;
        this.historial.update(h => [linea, ...h].slice(0, 5));
      }));
    } catch (e) {
      this.rastreando.set(false);
      this.manejarError(e);
    }
  }

  private async detenerRastreo() {
    if (this.watchId) await Geolocation.clearWatch({ id: this.watchId });
    this.watchId = undefined;
    this.rastreando.set(false);
  }

  private actualizar(p: Position) {
    this.pos.set(p);
    const punto = L.latLng(p.coords.latitude, p.coords.longitude);
    if (!this.marcador) {
      this.marcador = L.circleMarker(punto, { radius: 9, fillOpacity: 1 }).addTo(this.mapa!).bindPopup('Estás aquí');
      this.mapa!.setView(punto, 17);
    } else {
      this.marcador.setLatLng(punto);
      this.mapa!.panTo(punto);
    }
    this.evaluarZona();
  }

  // Fórmula de Haversine: distancia en metros entre dos coordenadas
  private haversine(a: L.LatLng, b: L.LatLng) {
    const R = 6371000;
    const rad = (g: number) => (g * Math.PI) / 180;
    const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
      Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  cambiarRadio(ev: any) {
    this.radio.set(Number(ev.detail.value) || 0);
    this.circulo?.setRadius(this.radio());
    this.evaluarZona();
  }

  fijarCentro() {
    const p = this.pos();
    if (!p) return this.error.set('Primero obtén tu ubicación.');
    this.centro = L.latLng(p.coords.latitude, p.coords.longitude);
    this.circulo?.remove();
    this.circulo = L.circle(this.centro, { radius: this.radio(), color: 'green' }).addTo(this.mapa!);
    this.evaluarZona();
  }

  private describir(punto: L.LatLng) {
    const d = this.haversine(this.centro!, punto);
    return `${d <= this.radio() ? 'DENTRO' : 'FUERA'} de la zona, a ${d.toFixed(1)} m del centro`;
  }

  private evaluarZona() {
    const p = this.pos();
    if (this.centro && p) this.estadoZona.set('Tu posición: ' + this.describir(L.latLng(p.coords.latitude, p.coords.longitude)));
  }

  private probarPunto(punto: L.LatLng) {
    const texto = this.centro ? 'Punto tocado: ' + this.describir(punto) : 'Primero fija el centro de la zona.';
    this.prueba.set(texto);
    L.popup().setLatLng(punto).setContent(texto).openOn(this.mapa!);
  }

  async alternarSensor() {
    if (this.sensorActivo()) return this.detenerSensor();
    try {
      // iOS y algunos navegadores exigen pedir permiso
      const dm = (window as any).DeviceMotionEvent;
      if (dm?.requestPermission && (await dm.requestPermission()) !== 'granted') {
        return this.error.set('Permiso del sensor denegado.');
      }
      this.sensor = await Motion.addListener('accel', ev => this.zone.run(() => {
        const { x, y, z } = ev.accelerationIncludingGravity;
        this.acel.set({ x: x ?? 0, y: y ?? 0, z: z ?? 0 });
        if (Math.hypot(x ?? 0, y ?? 0, z ?? 0) > 18) {
          this.agitado.set(true);
          setTimeout(() => this.agitado.set(false), 1500);
        }
      }));
      this.sensorActivo.set(true);
    } catch {
      this.error.set('Este dispositivo no permite usar el acelerómetro.');
    }
  }

  private async detenerSensor() {
    await this.sensor?.remove();
    this.sensorActivo.set(false);
  }

  ngOnDestroy() {
    this.detenerRastreo();
    this.detenerSensor();
    this.mapa?.remove();
  }
}