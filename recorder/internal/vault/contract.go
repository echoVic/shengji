package vault

type Kind string

const (
	KindMeeting Kind = "meeting"
	KindIdea    Kind = "idea"
)

type InputType string

const (
	InputAudio InputType = "audio"
	InputText  InputType = "text"
)

const (
	SchemaVersion = 1
	CodecPCM16LE  = "pcm_s16le"
	SampleRateHz  = 16000
	Channels      = 1
)

type Manifest struct {
	SchemaVersion int        `json:"schemaVersion"`
	ID            string     `json:"id"`
	KindIntent    Kind       `json:"kindIntent"`
	InputType     InputType  `json:"inputType"`
	CreatedAt     string     `json:"createdAt"`
	EndedAt       *string    `json:"endedAt"`
	Text          string     `json:"text"`
	Recovered     bool       `json:"recovered"`
	Audio         *AudioInfo `json:"audio"`
	Markers       []Marker   `json:"markers"`
	Capture       *Capture   `json:"capture"`
}

type AudioInfo struct {
	Codec           string  `json:"codec"`
	SampleRateHz    int     `json:"sampleRateHz"`
	Channels        int     `json:"channels"`
	TotalDurationMs int64   `json:"totalDurationMs"`
	Chunks          []Chunk `json:"chunks"`
}

type Chunk struct {
	Index      int    `json:"index"`
	File       string `json:"file"`
	StartMs    int64  `json:"startMs"`
	DurationMs int64  `json:"durationMs"`
	Bytes      int64  `json:"bytes"`
}

type Marker struct {
	AtMs int64  `json:"atMs"`
	Text string `json:"text"`
}

type Capture struct {
	DeviceName string `json:"deviceName"`
}
