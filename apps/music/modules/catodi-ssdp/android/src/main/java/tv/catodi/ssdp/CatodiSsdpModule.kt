// SSDP search for Catodi Music (MUSIC-5): sends a standard M-SEARCH on the Wi-Fi (or Ethernet) network, never a VPN or
// mobile data, and hands back the raw replies. Parsing, the private-address rule and the description are TypeScript
// (packages/upnp parseSsdp, src/lan.ts); this file only opens a socket. Only search replies: no NOTIFY listener.
package tv.catodi.ssdp

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetSocketAddress
import java.net.SocketTimeoutException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private val SSDP_GROUP = InetSocketAddress("239.255.255.250", 1900)
private const val SSDP_MAX = 4096

/** 10/8, 172.16/12, 192.168/16, 169.254/16 (the same rule as packages/upnp isPrivateIpv4). */
fun isPrivateIpv4(host: String): Boolean {
  val b = host.split(".").map { it.toIntOrNull() ?: return false }
  if (b.size != 4 || b.any { it !in 0..255 }) return false
  return b[0] == 10 || (b[0] == 172 && b[1] in 16..31) || (b[0] == 192 && b[1] == 168) || (b[0] == 169 && b[1] == 254)
}

class CatodiSsdpModule : Module() {
  private val context: Context get() = requireNotNull(appContext.reactContext).applicationContext

  @Suppress("DEPRECATION") // allNetworks: the only way to list networks without a callback
  private fun lan(): Network? {
    val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    return cm.allNetworks.firstOrNull { n ->
      cm.getNetworkCapabilities(n)?.let {
        (it.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || it.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) &&
          !it.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
      } == true
    }
  }

  /** M-SEARCH for `target` three times (UDP loses packets), the replies until `ms` passed. No Wi-Fi: none. */
  private suspend fun search(target: String, ms: Int): List<Map<String, String>> = withContext(Dispatchers.IO) {
    // The target goes into a header line: nothing that could end it.
    if (target.isEmpty() || target.length > 200 || target.any { it < ' ' || it.code > 126 }) return@withContext emptyList()
    val network = lan() ?: return@withContext emptyList()
    val query = "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: $target\r\n\r\n"
      .toByteArray(Charsets.ISO_8859_1)
    val lock = (context.getSystemService(Context.WIFI_SERVICE) as WifiManager).createMulticastLock("catodi-ssdp")
    val out = mutableListOf<Map<String, String>>()
    // The socket first: if it cannot open, no multicast lock is left held (it costs battery).
    val socket = DatagramSocket()
    lock.acquire()
    try {
      network.bindSocket(socket)
      socket.soTimeout = 250
      val end = System.currentTimeMillis() + ms.coerceIn(500, 10_000)
      val buf = ByteArray(SSDP_MAX + 1)
      var sent = 0
      var nextSend = 0L
      while (System.currentTimeMillis() < end) {
        if (sent < 3 && System.currentTimeMillis() >= nextSend) {
          runCatching { socket.send(DatagramPacket(query, query.size, SSDP_GROUP)) }
          sent++
          nextSend = System.currentTimeMillis() + 300
        }
        val p = DatagramPacket(buf, buf.size)
        try {
          socket.receive(p)
        } catch (_: SocketTimeoutException) {
          continue
        } catch (_: IOException) {
          break
        }
        val from = p.address?.hostAddress ?: continue
        if (p.length > SSDP_MAX || !isPrivateIpv4(from) || out.size >= 256) continue
        out.add(mapOf("from" to from, "text" to String(p.data, 0, p.length, Charsets.UTF_8)))
      }
    } finally {
      socket.close()
      lock.release()
    }
    out
  }

  override fun definition() = ModuleDefinition {
    Name("CatodiSsdp")
    AsyncFunction("search") Coroutine { target: String, ms: Int -> search(target, ms) }
  }
}
