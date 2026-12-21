# Get the apps

Every browser works right away. The apps are still in testing, so for Android and LG TVs you can install them from a file.

## Where each app stands

### Browser

Ready: open your server's address.

### iPhone, iPad and Apple TV

In a closed TestFlight beta. There is no file to install yourself. On iPhone and iPad, open your server's address in Safari for now.

### Android and Android TV

In closed testing on Google Play. [Install the file on a phone or tablet](#android) or [on a TV](#android-tv).

### LG TV

Submitted to LG's store. [Install the file](#lg) meanwhile.

### These copies don't update by themselves

Install a newer file over the old one; you stay signed in. The Android files are signed with another key than the Play versions, so to change to Google Play later, uninstall this copy first and sign in again.

<a id="android"></a>

## Android phone or tablet

For Android 7 or newer on a 64-bit device.

[Download Catodi](https://github.com/catodi-tv/catodi/releases/latest/download/catodi-android.apk)

[Download Catodi Music](https://github.com/catodi-tv/catodi/releases/latest/download/catodi-music-android.apk)

## 1. Download the file on the phone

Open this page in the phone's browser and tap the download. Android may warn that the file could be harmful, as it does for every app from outside the Play Store.

## 2. Allow the browser to install apps

Open the finished download. The first time, Android asks for permission: tap Settings, switch on Allow from this source, and go back.

## 3. Install and open

Tap Install, then open the app and type your server's address, or open an [invite link](https://docs.catodi.tv/invites/index.md). You can switch the browser's permission off again.

<a id="android-tv"></a>

## Android TV and Google TV

For Android 7 or newer. Catodi Music has no TV app.

[Download for Android TV](https://github.com/catodi-tv/catodi/releases/latest/download/catodi-android-tv.apk)

## 1. Get Downloader on the TV

Install the free app [Downloader by AFTVnews](https://www.aftvnews.com/downloader/) from the Play Store on the TV.

## 2. Let it install apps

In the TV's settings, find Install unknown apps (or Unknown sources) and allow Downloader. The place differs by TV: look under Apps, Security & restrictions or Developer options. No Developer options? In the About page, press OK on the build number seven times.

## 3. Enter the address

Type this in Downloader, then choose Install when the download is done.

`github.com/catodi-tv/catodi/releases/latest/download/catodi-android-tv.apk`

## 4. Sign in

Open Catodi and [sign in with a code](https://docs.catodi.tv/tv/index.md).

### From a computer instead

With adb: switch on USB or network debugging in the TV's Developer options, run these with the TV's own address, and accept the question on the TV.

```
adb connect 192.168.1.30
adb install -r catodi-android-tv.apk
```

<a id="lg"></a>

## LG TV

LG only allows this through its Developer Mode, which needs a free LG developer account and a computer on the same network. Take the file for your TV's screen:

Ultra HD (4K) and 8K models:

[Download for 4K LG TVs](https://github.com/catodi-tv/catodi/releases/latest/download/catodi-lg-4k.ipk)

Full HD models:

[Download for Full HD LG TVs](https://github.com/catodi-tv/catodi/releases/latest/download/catodi-lg-full-hd.ipk)

If the picture doesn't fit the screen, you have the other one: install the right file over it.

## 1. Make a developer account

Sign up on [LG's developer site](https://webostv.developer.lge.com/) with an email and a password.

## 2. Turn on Developer Mode

On the TV, install the app Developer Mode from LG's store. Open it, sign in with that account and switch on Dev Mode Status. The TV restarts.

## 3. Connect the computer

Install [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop/releases/latest), a free tool by the webOS Homebrew project. On the TV, open Developer Mode again and switch on Key Server. In Dev Manager, add the TV with its address and the passphrase the TV shows.

## 4. Install Catodi

In Dev Manager's list of apps, choose Install and pick the file. Catodi then shows up among the TV's apps: open it and [sign in with a code](https://docs.catodi.tv/tv/index.md).

### Extend Developer Mode in time

A Developer Mode session has a time limit, shown as Remain Session in the Developer Mode app. Press Extend there before it runs out: once it has, the TV removes the apps installed this way, and you start again. Your account and everything you watched stay on your server.

### With LG's command line tools

Add the TV once with `ares-setup-device` as in [LG's guide](https://webostv.developer.lge.com/develop/getting-started/developer-mode-app), here under the name mytv, then:

```
ares-novacom --device mytv --getkey
ares-install --device mytv catodi-lg-4k.ipk
```

## Check a download

Optional: [SHA256SUMS](https://github.com/catodi-tv/catodi/releases/latest/download/SHA256SUMS) lists the checksum of each file. In the folder with both, on Linux:

```
sha256sum -c --ignore-missing SHA256SUMS
```

On a Mac or on Windows, compare the output with the file's line in SHA256SUMS:

```
shasum -a 256 catodi-android.apk
certutil -hashfile catodi-android.apk SHA256
```
