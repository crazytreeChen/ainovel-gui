// Package netguard 提供出站 HTTP 请求的 URL 与目标地址校验。
package netguard

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// ValidateHost 拒绝本地、内网、链路本地、多播等非公网主机。
func ValidateHost(host string) error {
	lower := strings.ToLower(strings.TrimSuffix(strings.Trim(host, "[]"), "."))
	if lower == "" {
		return fmt.Errorf("缺少主机名")
	}
	if lower == "localhost" || strings.HasSuffix(lower, ".localhost") ||
		strings.HasSuffix(lower, ".local") || strings.HasSuffix(lower, ".internal") {
		return fmt.Errorf("不允许访问本地或内网主机: %s", host)
	}
	if strings.Contains(lower, "%") {
		return fmt.Errorf("主机名不能包含地址区域标识: %s", host)
	}
	if ip := net.ParseIP(lower); ip != nil && !IsPublicIP(ip) {
		return fmt.Errorf("不允许访问非公网地址: %s", host)
	}
	return nil
}

// ValidateURL 仅允许指向公网主机的 HTTPS 地址。
func ValidateURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return nil, fmt.Errorf("URL 无效: %w", err)
	}
	if u.Scheme != "https" {
		return nil, fmt.Errorf("仅允许 HTTPS 地址")
	}
	if u.User != nil {
		return nil, fmt.Errorf("URL 不允许包含认证信息")
	}
	if err := ValidateHost(u.Hostname()); err != nil {
		return nil, err
	}
	return u, nil
}

// IsPublicIP 判断 IP 是否属于可访问的公网地址。
func IsPublicIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	if ip4 := ip.To4(); ip4 != nil {
		a, b, c := ip4[0], ip4[1], ip4[2]
		if a == 0 || a == 10 || a == 127 {
			return false
		}
		if a == 169 && b == 254 {
			return false
		}
		if a == 172 && b >= 16 && b <= 31 {
			return false
		}
		if a == 192 && b == 168 {
			return false
		}
		if a == 100 && b >= 64 && b <= 127 {
			return false
		}
		if a == 192 && b == 0 && (c == 0 || c == 2) {
			return false
		}
		if a == 198 && (b == 18 || b == 19) {
			return false
		}
		if a == 198 && b == 51 && c == 100 {
			return false
		}
		if a == 203 && b == 0 && c == 113 {
			return false
		}
		return a < 224
	}
	ip16 := ip.To16()
	if ip16 == nil {
		return false
	}
	// IPv4-compatible 地址（::a.b.c.d）、未指定地址与回环地址
	allZeroPrefix := true
	for _, b := range ip16[:12] {
		if b != 0 {
			allZeroPrefix = false
			break
		}
	}
	if allZeroPrefix {
		return false
	}
	if ip16[0] == 0xff {
		return false
	}
	if ip16[0] == 0xfe && (ip16[1]&0xc0) == 0x80 {
		return false
	}
	if (ip16[0] & 0xfe) == 0xfc {
		return false
	}
	// 2001:db8::/32 文档地址
	if ip16[0] == 0x20 && ip16[1] == 0x01 && ip16[2] == 0x0d && ip16[3] == 0xb8 {
		return false
	}
	return true
}

func dialPublic(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	if err := ValidateHost(host); err != nil {
		return nil, err
	}
	dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	if ip := net.ParseIP(strings.Trim(host, "[]")); ip != nil {
		return dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
	}
	ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil {
		return nil, err
	}
	if len(ips) == 0 {
		return nil, fmt.Errorf("无法解析主机: %s", host)
	}
	for _, ipAddr := range ips {
		if !IsPublicIP(ipAddr.IP) {
			return nil, fmt.Errorf("主机 %s 解析到非公网地址", host)
		}
	}
	var lastErr error
	for _, ipAddr := range ips {
		conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(ipAddr.IP.String(), port))
		if dialErr == nil {
			return conn, nil
		}
		lastErr = dialErr
	}
	return nil, lastErr
}

// IsLocalIP 判断 IP 是否属于本地/局域网地址（用于用户显式配置的本地 Provider）。
func IsLocalIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	if ip4 := ip.To4(); ip4 != nil {
		a, b := ip4[0], ip4[1]
		return a == 127 || a == 10 || (a == 172 && b >= 16 && b <= 31) ||
			(a == 192 && b == 168) || (a == 100 && b >= 64 && b <= 127)
	}
	ip16 := ip.To16()
	if ip16 == nil {
		return false
	}
	allZero := true
	for _, b := range ip16[:15] {
		if b != 0 {
			allZero = false
			break
		}
	}
	if allZero && ip16[15] == 1 {
		return true
	}
	return (ip16[0] & 0xfe) == 0xfc
}

func isLocalHost(host string) bool {
	lower := strings.ToLower(strings.TrimSuffix(strings.Trim(host, "[]"), "."))
	if lower == "" || strings.Contains(lower, "%") {
		return false
	}
	if lower == "localhost" || strings.HasSuffix(lower, ".localhost") || strings.HasSuffix(lower, ".local") {
		return true
	}
	if ip := net.ParseIP(lower); ip != nil {
		return IsLocalIP(ip)
	}
	// 单标签主机名通常为局域网或容器内服务名（如 ollama）
	return !strings.Contains(lower, ".")
}

// ValidateProviderURL 校验用户配置的 Provider base_url：
// 公网地址仅允许 HTTPS；本地/局域网地址允许 HTTP 与 HTTPS；始终拒绝 URL 认证信息与危险地址。
func ValidateProviderURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return nil, fmt.Errorf("URL 无效: %w", err)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return nil, fmt.Errorf("仅允许 HTTP 或 HTTPS 地址")
	}
	if u.User != nil {
		return nil, fmt.Errorf("URL 不允许包含认证信息")
	}
	host := u.Hostname()
	if host == "" {
		return nil, fmt.Errorf("缺少主机名")
	}
	if err := ValidateHost(host); err != nil && !isLocalHost(host) {
		return nil, err
	}
	if u.Scheme == "http" && !isLocalHost(host) {
		return nil, fmt.Errorf("仅本地或内网 Provider 允许使用 HTTP 地址")
	}
	return u, nil
}

// NewClient 创建带超时、重定向上限与公网地址校验的 HTTP 客户端。
func NewClient(timeout time.Duration) *http.Client {
	// 不使用环境代理：确保 DialContext 能解析并校验目标主机后直连公网 IP，
	// 避免通过代理绕过地址校验。
	transport := &http.Transport{
		DialContext:           dialPublic,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          10,
		IdleConnTimeout:       30 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
	}
	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return fmt.Errorf("重定向次数过多")
			}
			if _, err := ValidateURL(req.URL.String()); err != nil {
				return fmt.Errorf("拒绝不安全的重定向: %w", err)
			}
			return nil
		},
	}
}

func dialProvider(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return nil, err
	}
	if strings.Contains(host, "%") {
		return nil, fmt.Errorf("主机名不能包含地址区域标识: %s", host)
	}
	dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	if ip := net.ParseIP(strings.Trim(host, "[]")); ip != nil {
		if !IsPublicIP(ip) && !IsLocalIP(ip) {
			return nil, fmt.Errorf("不允许访问该地址: %s", host)
		}
		return dialer.DialContext(ctx, network, net.JoinHostPort(ip.String(), port))
	}
	ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
	if err != nil {
		return nil, err
	}
	if len(ips) == 0 {
		return nil, fmt.Errorf("无法解析主机: %s", host)
	}
	for _, ipAddr := range ips {
		if !IsPublicIP(ipAddr.IP) && !IsLocalIP(ipAddr.IP) {
			return nil, fmt.Errorf("主机 %s 解析到不允许的地址", host)
		}
	}
	var lastErr error
	for _, ipAddr := range ips {
		conn, dialErr := dialer.DialContext(ctx, network, net.JoinHostPort(ipAddr.IP.String(), port))
		if dialErr == nil {
			return conn, nil
		}
		lastErr = dialErr
	}
	return nil, lastErr
}

// NewProviderClient 创建用于用户配置 Provider 的 HTTP 客户端：
// 允许访问本地/局域网 Provider，但仍拒绝危险地址、认证信息与非预期重定向。
func NewProviderClient(timeout time.Duration) *http.Client {
	transport := &http.Transport{
		DialContext:           dialProvider,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          10,
		IdleConnTimeout:       30 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ResponseHeaderTimeout: 30 * time.Second,
	}
	return &http.Client{
		Timeout:   timeout,
		Transport: transport,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 5 {
				return fmt.Errorf("重定向次数过多")
			}
			if len(via) > 0 {
				initial := via[0].URL
				if initial.Scheme == "https" && req.URL.Scheme != "https" {
					return fmt.Errorf("拒绝 HTTPS 降级重定向")
				}
				if !isLocalHost(initial.Hostname()) && isLocalHost(req.URL.Hostname()) {
					return fmt.Errorf("拒绝重定向到本地地址")
				}
			}
			if _, err := ValidateProviderURL(req.URL.String()); err != nil {
				return fmt.Errorf("拒绝不安全的重定向: %w", err)
			}
			return nil
		},
	}
}
