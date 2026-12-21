// SSDP bridge inside the phone emulator (harness only, `dev.sh ssdp`): the emulator's user-mode NAT drops multicast, so
// the app's M-SEARCH never leaves the guest. This joins the SSDP group in the guest, passes each search by unicast to
// music-server.ts (EMU_SSDP_PORT, on the host as 10.0.2.2) and hands every answer to the asker from the guest's own
// address, the one the answer's LOCATION names (a toybox nc beside it forwards that port to the lab speaker).
//   ssdp-guest <guest ip> <host udp port>        built with the NDK in the SDK image, run as root in the guest
#include <arpa/inet.h>
#include <netinet/in.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <unistd.h>

int main(int argc, char **argv) {
  if (argc != 3) {
    fprintf(stderr, "usage: ssdp-guest <guest ip> <host udp port>\n");
    return 2;
  }
  int group = socket(AF_INET, SOCK_DGRAM, 0), up = socket(AF_INET, SOCK_DGRAM, 0), down = socket(AF_INET, SOCK_DGRAM, 0);
  int one = 1;
  setsockopt(group, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
  struct sockaddr_in a = {.sin_family = AF_INET, .sin_port = htons(1900), .sin_addr.s_addr = htonl(INADDR_ANY)};
  if (bind(group, (struct sockaddr *)&a, sizeof a) < 0) return perror("bind 1900"), 1;
  struct ip_mreq m = {.imr_interface.s_addr = inet_addr(argv[1])};
  m.imr_multiaddr.s_addr = inet_addr("239.255.255.250");
  if (setsockopt(group, IPPROTO_IP, IP_ADD_MEMBERSHIP, &m, sizeof m) < 0) return perror("join"), 1;
  struct sockaddr_in self = {.sin_family = AF_INET, .sin_addr.s_addr = inet_addr(argv[1])};
  if (bind(down, (struct sockaddr *)&self, sizeof self) < 0) return perror("bind guest ip"), 1;
  struct sockaddr_in host = {.sin_family = AF_INET, .sin_port = htons(atoi(argv[2])), .sin_addr.s_addr = inet_addr("10.0.2.2")};
  struct timeval wait = {.tv_sec = 1};
  setsockopt(up, SOL_SOCKET, SO_RCVTIMEO, &wait, sizeof wait);
  char buf[4096];
  for (;;) {
    struct sockaddr_in from;
    socklen_t fl = sizeof from;
    ssize_t n = recvfrom(group, buf, sizeof buf, 0, (struct sockaddr *)&from, &fl);
    if (n <= 0 || strncmp(buf, "M-SEARCH", 8) != 0) continue;
    sendto(up, buf, n, 0, (struct sockaddr *)&host, sizeof host);
    ssize_t r;
    while ((r = recv(up, buf, sizeof buf, 0)) > 0) sendto(down, buf, r, 0, (struct sockaddr *)&from, sizeof from);
  }
}
