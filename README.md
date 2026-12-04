# MamiSes — Sesli Sohbet & Ekran Yayını

Arkadaşlarınla anında sesli konuşma, özelleştirilebilir **Bas-Konuş (Push-to-Talk)**, **Anlık Mikrofon Kapatma**, **Oda Sistemi** ve **1080p60 Ekran Yayını** sunan, **Vercel** üzerinde sunucusuz (sıfır kurulumla) çalışan WebRTC uygulaması.

## Özellikler

- **Oda Mantığı:** Rastgele oda kodu oluştur veya kendi kodunla katıl. Tek tıkla davet linki kopyala (`?room=ODA-KODU`).
- **Bas-Konuş (Push-to-Talk) & Tuş Atama:** Klavyeden herhangi bir tuşu veya mouse yan tuşlarını (`Mouse 4 / 5 / Orta Tık`) ata. Bırakma gecikmesi (release delay) ve onay bip sesleri ayarlanabilir. İstenirse **Açık Mikrofon (Ses Algılama)** moduna anında geçilebilir.
- **Anlık Mikrofon Kapatma & Kulaklık Kapatma (Deafen):** Tek tıkla veya atanabilir kısayol tuşuyla (`M`) anında sustur.
- **Ekran Yayını (Yayın Aç):** `720p 30fps`, `1080p 30fps`, `1080p 60fps` veya `Kaynak` kalitesinde ekran/pencere/sekme paylaşımı, sistem sesi paylaşımı, tam ekran, Picture-in-Picture ve ayrı yayın ses seviyesi kontrolü.
- **Kişiye Özel Ses Kontrolü & Sohbet:** Odadaki her kişi için ayrı ses seviyesi/susturma ve P2P yazılı sohbet.
- **Vercel Uyumlu Sunucusuz Mimari:** Ses ve ekran akışı doğrudan P2P (WebRTC) ile gider. Oda keşfi ve bağlantı kurulumu AES-256-GCM şifreli 3 yedekli WSS MQTT sinyal ağı (EMQX, HiveMQ, Mosquitto) üzerinden yapılır — harici backend gerekmez.

## Yerel Çalıştırma

```bash
npm install
npm run dev
```

## Vercel ile Yayınlama

Hiçbir ortam değişkeni veya ek sunucu gerekmez:

1. Projeyi GitHub'a yükleyip **Vercel Dashboard → Add New Project** üzerinden import edin (**Framework Preset: Vite**, **Build Command: `npm run build`**, **Output Directory: `dist`**) **veya**
2. Doğrudan CLI ile yayınlayın:
   ```bash
   npx vercel --prod
   ```

> **Not:** Tarayıcı güvenliği gereği mikrofon ve ekran paylaşımı yalnızca `https://` (Vercel otomatik sağlar) veya `http://localhost` üzerinde çalışır.
