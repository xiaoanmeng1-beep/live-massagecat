// A single, read-only subscription. Only the parent bridge sees stdout.
// No browser, data directory or IM sender. A signed-in read session is optional
// and only comes from the desktop's private parent pipe.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	live "github.com/jwwsjlm/douyinLive/v2"
	d "github.com/jwwsjlm/douyinlive-proto/generated/new_douyin"
	"google.golang.org/protobuf/proto"
)

type record struct {
	Kind    string `json:"kind"`
	Room    string `json:"room"`
	Anchor  string `json:"anchor,omitempty"`
	Account bool   `json:"account,omitempty"`
	RoomID  string `json:"roomId,omitempty"`
	Type    string `json:"type,omitempty"`
	MsgID   string `json:"msgId,omitempty"`
	Created uint64 `json:"created,omitempty"`
	Name    string `json:"name,omitempty"`
	Text    string `json:"text,omitempty"`
	UID     string `json:"uid,omitempty"`
	SecUID  string `json:"secUid,omitempty"`
	Avatar  string `json:"avatar,omitempty"`
	Gift    string `json:"gift,omitempty"`
	Count   uint64 `json:"count,omitempty"`
}

func decimal(n uint64) string {
	if n == 0 {
		return ""
	}
	return strconv.FormatUint(n, 10)
}

// Fetch the avatar URL only; the desktop app decides whether this comment
// enters the queue before it loads an image or resolves a private recipient.
func avatar(u *d.Webcast_Data_User) string {
	for _, list := range [][]string{u.GetAvatarThumb().GetUrlList(), u.GetAvatarMedium().GetUrlList()} {
		for _, s := range list {
			if strings.HasPrefix(s, "https://") && len(s) <= 2048 {
				return s
			}
		}
	}
	return ""
}

func decode(m *live.LiveMessage) (record, bool) {
	var common *d.Webcast_Im_Common
	var user *d.Webcast_Data_User
	r := record{Kind: "event", Room: m.LiveID, RoomID: m.RoomID, MsgID: decimal(m.Raw.GetMsgId())}
	switch m.GetMethod() {
	case live.WebcastChatMessage:
		v := new(d.Webcast_Im_ChatMessage)
		if proto.Unmarshal(m.GetPayload(), v) != nil || v.GetVisibleToSender() || v.GetSendReview() ||
			v.GetPublicAreaCommon().GetNeedFilterDisplay() || v.GetPublicAreaCommon().GetIsAiMsg() {
			return record{}, false
		}
		common, user = v.GetCommon(), v.GetUser()
		r.Type, r.Text, r.Created = "comment", strings.TrimSpace(v.GetContent()), v.GetEventTime()
		if r.Text == "" {
			return record{}, false
		}
		r.UID, r.SecUID, r.Avatar = decimal(user.GetId()), user.GetSecUid(), avatar(user)
		// Some rooms use the same anonymous placeholder for unrelated viewers.
		// Never treat it as a conversation key or as a private recipient.
		if r.UID == "111111" {
			r.UID = ""
			if r.SecUID == "" {
				r.Avatar = ""
			}
		}
	case live.WebcastMemberMessage:
		v := new(d.Webcast_Im_MemberMessage)
		if proto.Unmarshal(m.GetPayload(), v) != nil || v.GetAction() != 1 || v.GetIsSetToAdmin() {
			return record{}, false
		}
		common, user = v.GetCommon(), v.GetUser()
		r.Type = "join"
	case live.WebcastSocialMessage:
		v := new(d.Webcast_Im_SocialMessage)
		if proto.Unmarshal(m.GetPayload(), v) != nil || v.GetAction() != 1 {
			return record{}, false
		}
		common, user = v.GetCommon(), v.GetUser()
		r.Type = "follow"
	case live.WebcastGiftMessage:
		v := new(d.Webcast_Im_GiftMessage)
		if proto.Unmarshal(m.GetPayload(), v) != nil {
			return record{}, false
		}
		common, user = v.GetCommon(), v.GetUser()
		r.Type, r.Gift = "gift", strings.TrimSpace(v.GetGift().GetName())
		if r.Gift == "" {
			return record{}, false
		}
		r.Count = max(1, v.GetRepeatCount(), v.GetComboCount())
	case live.WebcastControlMessage:
		v := new(d.Webcast_Im_ControlMessage)
		if proto.Unmarshal(m.GetPayload(), v) != nil || v.GetAction() != 3 {
			return record{}, false
		}
		common = v.GetCommon()
		r.Kind = "ended"
	default:
		return record{}, false
	}
	if rid := decimal(common.GetRoomId()); rid != "" && rid != m.RoomID {
		return record{}, false
	}
	if r.Kind == "ended" {
		return r, true
	}
	if user == nil {
		return record{}, false
	}
	if r.MsgID == "" {
		r.MsgID = decimal(common.GetMsgId())
	}
	if r.Created == 0 {
		r.Created = common.GetCreateTime()
	}
	r.Name = strings.TrimSpace(user.GetNickname())
	return r, r.Name != ""
}

type stream struct {
	mu            sync.Mutex
	out           *json.Encoder
	room, roomID  string
	anchor        string
	ready, closed bool
	account       bool
	lastBeat      time.Time
}

func (s *stream) state(kind string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || kind == "ready" && s.ready {
		return
	}
	if kind == "ready" {
		s.ready = true
		s.lastBeat = time.Now()
	} else {
		s.closed = true
	}
	s.out.Encode(record{Kind: kind, Room: s.room, RoomID: s.roomID, Anchor: s.anchor, Account: s.account})
}

func (s *stream) receive(m *live.LiveMessage) {
	if m == nil || m.Raw == nil || m.LiveID != s.room || m.RoomID != s.roomID {
		return
	}
	// The first event can arrive before the goroutine waiting on Ready runs.
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return
	}
	if !s.ready || time.Since(s.lastBeat) >= 5*time.Second {
		status := record{Kind: "beat", Room: s.room, RoomID: s.roomID}
		if !s.ready {
			s.ready = true
			status.Kind, status.Anchor, status.Account = "ready", s.anchor, s.account
		}
		s.out.Encode(status)
		s.lastBeat = time.Now()
	}
	if r, ok := decode(m); ok {
		if r.Kind == "ended" {
			s.closed = true
		}
		s.out.Encode(r)
	}
}

func run(room, session string) {
	s := &stream{room: room, out: json.NewEncoder(os.Stdout), account: session != ""}
	c, err := live.NewDouyinLiveWithSlog(room, slog.New(slog.DiscardHandler), session)
	if err != nil {
		s.state("failed")
		return
	}
	defer c.Dispose()
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	status, err := c.CheckLiveStatus(ctx)
	cancel()
	s.anchor = strings.TrimSpace(status.LiveName)
	switch status.Code {
	case live.LiveStatusNoRoom, live.LiveStatusOffline:
		s.state("offline")
		return
	case live.LiveStatusNotFound:
		s.state("not-found")
		return
	case live.LiveStatusOnline:
		if err != nil || status.RoomID == "" || status.LiveID != room {
			s.state("failed")
			return
		}
	default:
		s.state("failed")
		return
	}
	s.roomID = status.RoomID
	c.SubscribeMessage(s.receive)
	ready, done := c.Ready(), make(chan error, 1)
	go func() { done <- c.Start() }()
	select {
	case err = <-done:
	case <-ready:
		s.state("ready")
		err = <-done
	}
	if errors.Is(err, live.ErrLiveNotStarted) {
		s.state("offline")
	} else {
		s.state("failed")
	}
}

func readAccount(in *bufio.Reader) (string, bool) {
	line, err := in.ReadSlice('\n')
	if err != nil || len(line) > 16385 {
		return "", false
	}
	header := string(line[:len(line)-1])
	if strings.IndexFunc(header, func(r rune) bool { return r < 32 || r > 126 }) >= 0 {
		return "", false
	}
	for _, pair := range strings.Split(header, ";") {
		name, value, ok := strings.Cut(strings.TrimSpace(pair), "=")
		if ok && (name == "sessionid" || name == "sessionid_ss") && value != "" {
			return header, true
		}
	}
	return "", false
}

func main() {
	in := bufio.NewReaderSize(os.Stdin, 16385)
	var account string
	if len(os.Args) == 3 && os.Args[2] == "--account-stdin" {
		var ok bool
		account, ok = readAccount(in)
		if !ok {
			os.Exit(2)
		}
	} else if len(os.Args) != 2 {
		os.Exit(2)
	}
	// An IPC parent can be terminated forcibly on Windows. Never leave an orphan.
	go func() { _, _ = io.Copy(io.Discard, in); os.Exit(0) }()
	run(os.Args[1], account)
}
