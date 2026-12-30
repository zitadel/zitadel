package network

import (
	"net"
	"strconv"
)

// ListenAddress returns the address the server binds to.
// An empty host binds to all available interfaces.
func ListenAddress(host string, port uint16) string {
	return net.JoinHostPort(host, strconv.Itoa(int(port)))
}

// LocalAddress returns the address ZITADEL uses to reach its own server,
// e.g. for the gRPC gateway and the ready command.
// If the server binds to all interfaces, localhost is used.
func LocalAddress(host string, port uint16) string {
	if ip := net.ParseIP(host); host == "" || (ip != nil && ip.IsUnspecified()) {
		host = "localhost"
	}
	return net.JoinHostPort(host, strconv.Itoa(int(port)))
}
